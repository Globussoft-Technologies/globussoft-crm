import { fetchApi } from "../utils/api";
import { useNotify } from "../utils/notify";
import { formatDateMedium as formatDate, formatDateTime, formatGenericCrmDateTime, formatTimestamp, tenantTimezone } from "../utils/date";
import {
  Fragment,
  useState,
  useEffect,
  useLayoutEffect,
  useContext,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import IntlTelInput from "@intl-tel-input/react";
import "intl-tel-input/styles";
import phoneCountryData from "intl-tel-input/data";
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import ReturnToBanner from "../components/ReturnToBanner";
import { CONTACT_LIFECYCLE_UPDATED_EVENT, CONTACT_NOTE_UPDATED_EVENT, CONTACT_TAGS_UPDATED_EVENT } from "../utils/contactLifecycleEvents";
import {
  UserPlus,
  Search,
  ArrowRightCircle,
  Eye,
  Plus,
  X,
  Pencil,
  Trash2,
  RefreshCw,
  Phone,
  FileText,
  Filter,
  SlidersHorizontal,
  Settings,
  Zap,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Activity as CallStatusIcon,
  ChevronUp,
  Copy,
  Check,
  MapPin,
  AlignRight,
  Image as ImageIcon,
} from "lucide-react";
import { AuthContext } from "../App";
import ColumnPicker from "../components/ColumnPicker";
import FilterPanel from "../components/FilterPanel";
import InlineCellEditor from "../components/InlineCellEditor";
import ScrollableSelect from "../components/ScrollableSelect";
import AutomationSelect from "../components/AutomationSelect";
import LeadScheduleDialog from "../components/LeadScheduleDialog";
import AutomationStepper from "../components/AutomationStepper";
import SearchableSelect from "../components/ui/SearchableSelect";
import TopScrollSync from "../components/TopScrollSync";
import {
  accessibleSubBrands,
  subBrandShortLabel,
} from "../utils/travelSubBrand";
import { useActiveSubBrand } from "../utils/subBrand";
import { copyToClipboard } from "../utils/clipboard";
import { validateGenericCrmInlinePhone } from "../utils/genericCrmInlinePhoneValidation";
import { fallbackTagColor, tagTextColor } from "../utils/genericTagColors";
import CallifiedLeadCallDialog from "../components/CallifiedLeadCallDialog";
import { useLeadCalling } from "../hooks/useLeadCalling";
import { usePermissions } from "../hooks/usePermissions";
import {
  LeadCallButton as WellnessLeadCallButton,
  LeadCallDialog as WellnessLeadCallDialog,
} from "../components/wellness/LeadCallAction";
import CallifiedCallDetailsDrawer from "../components/CallifiedCallDetailsDrawer";
import CallifiedCallStatusDrawer from "../components/CallifiedCallStatusDrawer";
import CampaignRuleValue from "../components/CampaignRuleValue";
import SettingsHelp from "../components/settings/SettingsHelp";
import CsvImportExportToolbar from "../components/wellness/CsvImportExportToolbar";
import DuplicateContactModal from "../components/DuplicateContactModal";
import GenericLeadsAssistant from "../components/GenericLeadsAssistant";
import { LeadCampaignDial, LeadSelectionBar } from '../components/LeadWorkspaceControls';
import LeadDemoCall from '../components/LeadDemoCall';
import { CallifiedConnection, CrmDialClock, DialToolbar, LeadDialRuns } from '../components/LeadDialWorkspace';
import { runLeadBatches } from '../utils/leadBulkWork';
import { useLeadCheckboxDrag } from '../utils/useLeadCheckboxDrag';
import { buildAssistantFilterState } from "../utils/leadAssistantFilters";
import { encodeRichTextHtml, richTextToPlainText, sanitizeRichTextHtml } from "../utils/richText";
import { GENERIC_LEAD_QUICK_ADD_FIELDS } from "../utils/genericLeadQuickAddFields";
import {
  genericLeadStatusValue,
} from "../utils/genericLeadStatus";
import { useGenericLeadStatuses } from '../hooks/useGenericLeadStatuses';
import PickupCustomerStatusDialog from "../components/PickupCustomerStatusDialog";
import PickupLocationSelect from "../components/PickupLocationSelect";
import "./Leads.css";
import "./generic-list-laptop.css";
import {
  PICKUP_STAGE_LABELS,
  formatPickupStatus,
} from "../utils/pickupCustomerStatus";

const SOURCE_OPTIONS = [
  "Organic",
  "Referral",
  "LinkedIn",
  "Cold Call",
  "Website",
  "Event",
  "Other",
];

// Generic CRM stores this field as text because web forms may submit values
// such as "11-50". A negative plain numeric value is invalid for a headcount;
// normalize only that display case without changing stored lead data or other
// verticals.
function formatGenericEmployeeCount(value) {
  const displayValue = String(value ?? "").trim();
  if (!displayValue) return "";
  const numericValue = Number(displayValue);
  return Number.isFinite(numericValue) && numericValue < 0
    ? "Invalid employee count"
    : displayValue;
}

// Built-in lead columns available for auto-campaign assignment rules.
const BUILTIN_RULE_COLUMNS = [
  { key: "source", label: "Source" },
  { key: "status", label: "Status" },
  { key: "company", label: "Company" },
  { key: "title", label: "Title" },
  { key: "industry", label: "Industry" },
  { key: "companySize", label: "Company Size" },
  { key: "subBrand", label: "Sub-brand" },
  { key: "name", label: "Name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "aiScore", label: "Lead Score" },
];
// Auto-campaign rules run before a Contact is inserted. Only expose table
// columns whose values exist at that point; campaign/call metrics/timestamps
// are circular or post-create projections and could never match reliably.
const AUTO_CAMPAIGN_RULE_COLUMN_KEYS = new Set([
  ...BUILTIN_RULE_COLUMNS.map((column) => column.key),
  "webForm",
  "firstName",
  "lastName",
  "website",
  "linkedin",
  "note",
  "stateCode",
  "firstTouchSource",
  "lastTouchSource",
  "treatmentOfInterest",
  "gst",
  "billingStateCode",
]);

function AutoCampaignSelect({ value, options, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [menuPosition, setMenuPosition] = useState(null);
  const selected = options.find((option) => String(option.id) === String(value));
  const filteredOptions = options.filter((option) => {
    const search = query.trim().toLowerCase();
    return !search || String(option.name || `Campaign ${option.id}`).toLowerCase().includes(search);
  });

  useEffect(() => {
    if (!open) return undefined;
    const updateMenuPosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) setMenuPosition({ left: rect.left, top: rect.bottom, width: Math.max(138, rect.width) });
    };
    const closeOnOutsideClick = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setOpen(false);
    };
    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
      document.removeEventListener("mousedown", closeOnOutsideClick);
    };
  }, [open]);

  const choose = (nextValue) => {
    onChange(nextValue);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} style={{ position: "relative", minWidth: 0 }}>
      <select className="input-field" value={value} disabled={disabled} tabIndex={-1} onChange={(event) => choose(event.target.value)} style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}>
        <option value="">Select campaign</option>
        {options.map((option) => <option key={option.id} value={String(option.id)}>{option.name || `Campaign ${option.id}`}</option>)}
      </select>
      <button ref={triggerRef} type="button" className="input-field" disabled={disabled} aria-label="Select campaign" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)} style={{ width: "100%", minWidth: 0, minHeight: 36, padding: "0.35rem 0.5rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, textAlign: "left", cursor: disabled ? "not-allowed" : "pointer", borderColor: open ? "#4b61d1" : undefined }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{selected?.name || "Select campaign"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && menuPosition && createPortal(
        <div ref={menuRef} role="listbox" aria-label="Select campaign options" style={{ position: "fixed", left: menuPosition.left, top: menuPosition.top, zIndex: 9999, width: Math.max(238, menuPosition.width), maxHeight: 300, overflowY: "auto", padding: 6, boxSizing: "border-box", border: "1px solid #d8dce5", borderRadius: 9, background: "#fff", boxShadow: "0 12px 28px rgba(15, 23, 42, 0.18)" }}>
          <input type="search" autoFocus aria-label="Search campaigns" placeholder="Search campaigns" value={query} onChange={(event) => setQuery(event.target.value)} style={{ width: "100%", height: 34, boxSizing: "border-box", marginBottom: 5, padding: "0.4rem 0.55rem", border: "1px solid #5865f2", borderRadius: 5, outline: "none", font: "inherit" }} />
          <button type="button" role="option" aria-selected={!value} onClick={() => choose("")} style={{ width: "100%", padding: "0.45rem 0.5rem", border: 0, borderRadius: 4, background: !value ? "#eef0ff" : "transparent", color: "#111827", textAlign: "left", cursor: "pointer" }}>Select campaign</button>
          {filteredOptions.map((option) => {
            const optionValue = String(option.id);
            const isSelected = optionValue === String(value);
            return <button key={option.id} type="button" role="option" aria-selected={isSelected} onClick={() => choose(optionValue)} style={{ width: "100%", padding: "0.45rem 0.5rem", border: 0, borderRadius: 4, background: isSelected ? "#eef0ff" : "transparent", color: "#111827", textAlign: "left", cursor: "pointer" }}>{option.name || `Campaign ${option.id}`}</button>;
          })}
          {!filteredOptions.length && <div style={{ padding: "0.5rem", color: "var(--text-secondary)", fontSize: "0.8rem" }}>No campaigns found</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}

function AutoLeadColumnSelect({ value, options, disabled, onChange }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [menuPosition, setMenuPosition] = useState(null);
  const selected = options.find((option) => option.key === value);
  const filteredOptions = options.filter((option) => {
    const search = query.trim().toLowerCase();
    return !search || `${option.label} ${option.key}`.toLowerCase().includes(search);
  });

  useEffect(() => {
    if (!open) return undefined;
    const updateMenuPosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (rect) setMenuPosition({ left: rect.left, top: rect.bottom, width: Math.max(238, rect.width) });
    };
    const closeOnOutsideClick = (event) => {
      if (!rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setOpen(false);
    };
    updateMenuPosition();
    window.addEventListener("resize", updateMenuPosition);
    window.addEventListener("scroll", updateMenuPosition, true);
    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => {
      window.removeEventListener("resize", updateMenuPosition);
      window.removeEventListener("scroll", updateMenuPosition, true);
      document.removeEventListener("mousedown", closeOnOutsideClick);
    };
  }, [open]);

  const choose = (nextValue) => {
    onChange(nextValue);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={rootRef} style={{ position: "relative", minWidth: 0 }}>
      <select className="input-field" value={value} disabled={disabled} tabIndex={-1} onChange={(event) => choose(event.target.value)} style={{ position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}>
        <option value="">Select column</option>
        {options.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select>
      <button ref={triggerRef} type="button" className="input-field" disabled={disabled} aria-label="Select column" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((current) => !current)} style={{ width: "100%", minWidth: 0, minHeight: 36, padding: "0.35rem 0.5rem", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, textAlign: "left", cursor: disabled ? "not-allowed" : "pointer", borderColor: open ? "#4b61d1" : undefined }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{selected?.label || "Select column"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && menuPosition && createPortal(
        <div ref={menuRef} role="listbox" aria-label="Select column options" style={{ position: "fixed", left: menuPosition.left, top: menuPosition.top, zIndex: 9999, width: menuPosition.width, maxHeight: 300, overflowY: "auto", padding: 6, boxSizing: "border-box", border: "1px solid #d8dce5", borderRadius: 9, background: "#fff", boxShadow: "0 12px 28px rgba(15, 23, 42, 0.18)" }}>
          <input type="search" autoFocus aria-label="Search CRM fields" placeholder="Search fields" value={query} onChange={(event) => setQuery(event.target.value)} style={{ width: "100%", height: 34, boxSizing: "border-box", marginBottom: 5, padding: "0.4rem 0.55rem", border: "1px solid #5865f2", borderRadius: 5, outline: "none", font: "inherit" }} />
          <button type="button" role="option" aria-selected={!value} onClick={() => choose("")} style={{ width: "100%", padding: "0.45rem 0.5rem", border: 0, borderRadius: 4, background: !value ? "#eef0ff" : "transparent", color: "#111827", textAlign: "left", cursor: "pointer" }}>Select CRM field</button>
          {filteredOptions.map((option) => {
            const isSelected = option.key === value;
            return <button key={option.key} type="button" role="option" aria-selected={isSelected} onClick={() => choose(option.key)} style={{ width: "100%", padding: "0.45rem 0.5rem", border: 0, borderRadius: 4, background: isSelected ? "#eef0ff" : "transparent", color: "#111827", textAlign: "left", cursor: "pointer" }}>{option.label}</button>;
          })}
          {!filteredOptions.length && <div style={{ padding: "0.5rem", color: "var(--text-secondary)", fontSize: "0.8rem" }}>No CRM fields found</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}

// #600  wellness vertical replaces the generic CRM source taxonomy with one
// that matches Patient-intake channels. WhatsApp is the dominant inbound
// channel for clinics; LinkedIn / Cold Call don't apply.
const TRAVEL_SOURCE_OPTIONS = [
  { value: "tmc_registration", label: "School Trip Registration" },
  { value: "brochure_request", label: "Trip Brochure Request" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "referral", label: "Traveler Referral" },
  { value: "website", label: "Travel Website" },
  { value: "phone", label: "Phone Call" },
  { value: "event", label: "Travel Event / Expo" },
  { value: "other", label: "Other" },
];
const WELLNESS_SOURCE_OPTIONS = [
  { value: "walk-in", label: "Walk-in" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "phone", label: "Phone" },
  { value: "website", label: "Website" },
  { value: "referral", label: "Referral" },
  { value: "organic", label: "Organic" },
  { value: "event", label: "Event" },
  { value: "other", label: "Other" },
];
// Preserve the established Wellness contract: bare Indian mobile or an
// optional +91/91-prefixed value. Generic CRM uses the country rules below.
const INDIAN_MOBILE_RE = /^(?:\+?91)?[6-9]\d{9}$/;
const LEAD_NAME_RE = /^[A-Za-z]+(?: +[A-Za-z]+)*$/;
const sanitizeLeadNameInput = (value) =>
  String(value || "")
    .replace(/[^A-Za-z ]/g, "")
    .replace(/ {2,}/g, " ");
const FIELD_LIMITS = {
  name: 191,
  email: 191,
  company: 191,
  title: 200,
  phone: 20,
  industry: 191,
  companySize: 191,
  website: 200,
  linkedin: 191,
  stateCode: 10,
  billingStateCode: 10,
  firstTouchSource: 191,
  lastTouchSource: 191,
  medium: 191,
  treatmentOfInterest: 191,
  gst: 15,
};
const GENERIC_GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9]Z[0-9A-Z]$/;

function validateTravelLeadPhone(value) {
  const phone = String(value ?? "").trim();
  if (!phone) return "";
  return /^\+?[0-9 ]+$/.test(phone) && /[0-9]/.test(phone)
    ? ""
    : "Enter a valid phone number using only digits, spaces, and an optional + at the beginning.";
}

function validateTravelSchoolName(value) {
  const name = String(value ?? "").trim();
  if (!name) return "";
  return /^[\p{L} ]+$/u.test(name)
    ? ""
    : "Enter a valid school name";
}

function getGenericEditFieldError(field, rawValue) {
  const value = String(rawValue ?? "").trim();
  if (field === "name") {
    if (!value) return "Name is required";
    if (!LEAD_NAME_RE.test(value)) return "Name can contain letters and spaces only";
  }
  if (field === "firstName" && value && (!LEAD_NAME_RE.test(value) || /\s/.test(value))) {
    return "First Name must contain one name only";
  }
  if (field === "lastName" && value && !LEAD_NAME_RE.test(value)) {
    return "Last Name can contain letters and spaces only";
  }
  if (field === "email") return getGenericInlineEmailError(value);
  if (field === "phone") return validateGenericCrmInlinePhone(value);
  if (field === "gst" && value && !GENERIC_GSTIN_RE.test(value)) {
    return "GSTIN must be a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5)";
  }
  if (["birthDate", "anniversary"].includes(field) && value) {
    const date = new Date(`${value}T00:00:00Z`);
    const currentYear = new Date().getUTCFullYear();
    const maxYear = field === "anniversary" ? currentYear + 1 : currentYear;
    if (Number.isNaN(date.getTime())) return `${field === "birthDate" ? "Birth Date" : "Anniversary"} is not a valid date`;
    if (date.getUTCFullYear() < 1900) return `${field === "birthDate" ? "Birth Date" : "Anniversary"} must be on or after 1900-01-01`;
    if (date.getUTCFullYear() > maxYear || (field === "birthDate" && date.getTime() > Date.now())) {
      return field === "birthDate" ? "Birth Date cannot be in the future" : `Anniversary must be on or before ${maxYear}-12-31`;
    }
  }
  const limit = FIELD_LIMITS[field];
  if (limit && value.length > limit) return `${field} must be at most ${limit} characters`;
  if (value && CONTROL_CHAR_RE.test(value)) return `${field} contains invalid control characters`;
  if (value && stripDangerousTags(value).stripped) return "HTML markup is not allowed";
  return "";
}

function genericEditErrorField(error) {
  const field = String(error?.body?.field || "").trim();
  if (field) return field;
  const code = String(error?.body?.code || "").toUpperCase();
  if (code.includes("GST")) return "gst";
  if (code.includes("BIRTH")) return "birthDate";
  if (code.includes("ANNIVERSARY")) return "anniversary";
  if (code.includes("EMAIL")) return "email";
  if (code.includes("PHONE")) return "phone";
  if (code.includes("NAME")) return "name";
  const message = String(error?.body?.error || "").toLowerCase();
  return Object.keys(GENERIC_ROW_EDIT_FIELD_CONFIG).find((key) =>
    message.startsWith(key.toLowerCase()) || message.includes(` ${key.toLowerCase()} `),
  ) || "";
}

const GENERIC_ROW_EDIT_FIELD_CONFIG = {
  name: { label: "Name", type: "text" },
  email: { label: "Email", type: "email" },
  company: { label: "Company", type: "text" },
  phone: { label: "Phone", type: "tel" },
  medium: { label: "Medium", type: "text" },
  subBrand: { label: "Sub-brand", type: "text" },
  tags: { label: "Tags", type: "tags" },
  assignedTo: { label: "Sales owner", type: "assignee", formKey: "assignedToId" },
  status: { label: "Status", type: "status" },
  title: { label: "Job Title", type: "text" },
  firstName: { label: "First Name", type: "text" },
  lastName: { label: "Last Name", type: "text" },
  website: { label: "Website URL", type: "url" },
  linkedin: { label: "LinkedIn", type: "url" },
  industry: { label: "Service Type", type: "text" },
  companySize: { label: "No Of Employee", type: "text" },
  note: { label: "Note", type: "textarea" },
  stateCode: { label: "State", type: "text" },
  firstTouchSource: { label: "First Touch Source", type: "text" },
  lastTouchSource: { label: "Last Touch Source", type: "text" },
  treatmentOfInterest: { label: "Treatment Of Interest", type: "text" },
  birthDate: { label: "Birth Date", type: "date" },
  anniversary: { label: "Anniversary", type: "date" },
  gst: { label: "GSTIN", type: "text" },
  billingStateCode: { label: "Billing State Code", type: "text" },
  campaign: { label: "Callified Campaign", type: "campaign", formKey: "callifiedCampaignId" },
  callStatus: { label: "Callified Status", type: "callStatus", formKey: "callifiedLeadStatus" },
};
const LEADS_PAGE_SIZE_OPTIONS = [10, 25, 50, 100];
const GENERIC_LEADS_PAGE_SIZE_OPTIONS = [10, 15, 25, 50, 100];
const MAX_LEADS_PAGE_SIZE = 500;
const GENERIC_LEADS_PAGE_SIZE = 10;
const LEAD_CUSTOM_FIELD_TYPE_OPTIONS = [
  { value: "text", label: "Text field" },
  { value: "textarea", label: "Text area" },
  { value: "number", label: "Number" },
  { value: "dropdown", label: "Dropdown" },
  { value: "radio", label: "Radio button" },
  { value: "date", label: "Date picker" },
  { value: "url", label: "URL" },
  { value: "checkbox", label: "Checkbox (Yes/No)" },
  { value: "multiselect", label: "Multiselect" },
];
const LEAD_CUSTOM_FIELD_TYPES_WITH_OPTIONS = new Set([
  "dropdown",
  "radio",
  "multiselect",
]);
const GENERIC_LEAD_SERVER_SORT_KEYS = new Set([
  "id",
  "name",
  "email",
  "phone",
  "whatsappPhone",
  "company",
  "aiScore",
  "assignedTo",
  "createdAt",
]);
const LEADS_COLUMN_LAYOUT_STORAGE_KEY = "globuscrm.leads.columnLayout.v1";
const LEADS_TABLE_DENSITY_STORAGE_KEY = "globuscrm.leads.tableDensity.v1";
const LEADS_COLUMN_ORDER_STORAGE_PREFIX = "globuscrm.leads.columnOrder.v1";
const readLeadsColumnLayout = (storageKey) => {
  const emptyLayout = {
    widths: {},
    collapsed: {},
    genericNameWidthUserSet: false,
  };
  if (typeof window === "undefined") return emptyLayout;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(storageKey) || "null");
    return {
      widths:
        parsed?.widths && typeof parsed.widths === "object"
          ? parsed.widths
          : {},
      collapsed:
        parsed?.collapsed && typeof parsed.collapsed === "object"
          ? parsed.collapsed
          : {},
      genericNameWidthUserSet: parsed?.genericNameWidthUserSet === true,
    };
  } catch {
    return emptyLayout;
  }
};
const LEADS_PAGINATION_STORAGE_PREFIX = "globuscrm.leads.pagination.v1";
const LEADS_DIAL_CAMPAIGNS_STORAGE_PREFIX =
  "globuscrm.leads.selectedDialCampaigns.v1";
const LEADS_FILTERS_STORAGE_PREFIX = "globuscrm.leads.filters.v1";
const CREATE_LEAD_FIELDS_STORAGE_PREFIX = "globuscrm.leads.createFields.v3";
const CREATE_LEAD_DRAFT_STORAGE_PREFIX = "globuscrm.leads.createDraft.v1";
const readCreateLeadDraft = (storageKey) => {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey) || "null");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : null;
  } catch {
    return null;
  }
};
const GENERIC_FIELD_CONFIG_SETTING_KEY = "generic.fieldConfig";
const DEFAULT_CREATE_LEAD_VISIBLE_FIELDS = [
  "name",
  "email",
  "company",
  "title",
  "phone",
  "source",
    "medium",
];
const loadCreateLeadFieldPrefs = (storageKey) => {
  if (typeof window === "undefined")
    return { visible: null, required: null, quickAddSnapshot: null, requiredSnapshot: null };
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) || "null");
    if (Array.isArray(saved)) {
      return {
        visible: saved.filter((key) => typeof key === "string"),
        required: null,
        quickAddSnapshot: null,
        requiredSnapshot: null,
      };
    }
    return {
      visible: Array.isArray(saved?.visible)
        ? saved.visible.filter((key) => typeof key === "string")
        : null,
      required: Array.isArray(saved?.required)
        ? saved.required.filter((key) => typeof key === "string")
        : null,
      quickAddSnapshot:
        saved?.quickAddSnapshot && typeof saved.quickAddSnapshot === "object"
          ? Object.fromEntries(
              Object.entries(saved.quickAddSnapshot).filter(
                ([key, value]) =>
                  typeof key === "string" && typeof value === "boolean",
              ),
            )
          : null,
      requiredSnapshot:
        saved?.requiredSnapshot && typeof saved.requiredSnapshot === "object"
          ? Object.fromEntries(
              Object.entries(saved.requiredSnapshot).filter(
                ([key, value]) =>
                  typeof key === "string" && typeof value === "boolean",
              ),
            )
          : null,
    };
  } catch (_err) {
    return { visible: null, required: null, quickAddSnapshot: null, requiredSnapshot: null };
  }
};

const readLeadsPaginationState = (storageKey) => {
  if (typeof window === "undefined") return null;
  try {
    const stored = JSON.parse(
      window.sessionStorage.getItem(storageKey) || "null",
    );
    if (
      !stored ||
      !Number.isInteger(Number(stored.pageIndex)) ||
      !Number.isInteger(Number(stored.pageSize))
    ) {
      return null;
    }
    return {
      pageIndex: Number(stored.pageIndex),
      pageSize: Number(stored.pageSize),
    };
  } catch {
    return null;
  }
};

const readLeadsColumnOrder = (storageKey) => {
  if (typeof window === "undefined") return null;
  try {
    const stored = JSON.parse(
      window.sessionStorage.getItem(storageKey) || "null",
    );
    return Array.isArray(stored)
      ? stored.filter((key) => typeof key === "string")
      : null;
  } catch {
    return null;
  }
};

const readLeadsPaginationStateFromQuery = (search) => {
  if (typeof search !== "string") return null;
  const params = new URLSearchParams(search);
  const page = Number(params.get("page"));
  if (!Number.isInteger(page) || page < 1) return null;
  const pageSize = Number(params.get("limit"));
  return {
    pageIndex: page - 1,
    pageSize:
      Number.isInteger(pageSize) && pageSize >= 1
        ? pageSize
        : GENERIC_LEADS_PAGE_SIZE,
  };
};

const LEADS_TABLE_QUERY_KEYS = [
  "q",
  "nameStartsWith",
  "source",
  "subBrand",
  "stage",
  "campaign",
  "callStatus",
  "leadStatus",
  "assignee",
  "scoreMin",
  "scoreMax",
  "medium",
  "filters",
  "sortBy",
  "sortDirection",
];

const readLeadsTableStateFromQuery = (search, { includeMedium = true } = {}) => {
  if (typeof search !== "string") return null;
  const params = new URLSearchParams(search);
  if (
    !params.has("page") &&
    !params.has("limit") &&
    !LEADS_TABLE_QUERY_KEYS.some((key) => params.has(key))
  ) {
    return null;
  }
  let advancedFilters = [];
  try {
    const parsed = JSON.parse(params.get("filters") || "[]");
    if (Array.isArray(parsed)) {
      advancedFilters = parsed.filter(
        (filter) =>
          filter &&
          typeof filter.field === "string" &&
          typeof filter.operator === "string" &&
          Array.isArray(filter.values),
      );
    }
  } catch {
    advancedFilters = [];
  }
  const medium = includeMedium ? params.get("medium") || "" : "";
  const mediumFilter = advancedFilters.find((filter) => filter.field === "medium");
  if (medium && !mediumFilter) {
    advancedFilters.push({
      field: "medium",
      label: "Medium",
      kind: "text",
      operator: "contains",
      values: [medium],
      valueLabels: [medium],
    });
  } else if (mediumFilter) {
    mediumFilter.label ||= "Medium";
    mediumFilter.kind ||= "text";
    mediumFilter.valueLabels ||= mediumFilter.values;
  }
  const sortDirection = params.get("sortDirection");
  const sortBy = params.get("sortBy");
  return {
    searchTerm: params.get("q") || "",
    nameStartsWith: params.get("nameStartsWith") || "",
    sourceFilter: params.get("source") || "",
    mediumFilter: medium,
    subBrandFilter: params.get("subBrand") || "",
    stageFilter: params.get("stage") || "",
    campaignFilter: params.get("campaign") || "",
    leadStatusFilter: params.has("callStatus")
      ? normalizeCallStatus(params.get("callStatus"))
      : params.get("leadStatus") || "",
    assigneeFilter: params.get("assignee") || "",
    scoreMin: params.get("scoreMin") || "",
    scoreMax: params.get("scoreMax") || "",
    advancedFilters,
    sortConfig:
      sortBy && ["asc", "desc"].includes(sortDirection)
        ? { key: sortBy, direction: sortDirection }
        : { key: null, direction: null },
  };
};

const setOptionalQueryParam = (params, key, value) => {
  const normalized = String(value ?? "").trim();
  if (normalized) params.set(key, normalized);
  else params.delete(key);
};

const buildLeadsListPath = (search, pageIndex, pageSize) => {
  const params = new URLSearchParams(search || "");
  params.set("page", String(Math.max(0, Number(pageIndex) || 0) + 1));
  params.set(
    "limit",
    String(Math.max(1, Number(pageSize) || GENERIC_LEADS_PAGE_SIZE)),
  );
  const query = params.toString();
  return query ? `/leads?${query}` : "/leads";
};
const LEADS_COLUMN_MIN_WIDTH = 72;
const LEADS_COLUMN_COLLAPSED_WIDTH = 52;
const LEADS_NAME_COLUMN_MIN_WIDTH = 220;
const LEADS_ACTIONS_COLUMN_WIDTH = 176;
const LEADS_TRAVEL_ACTIONS_COLUMN_WIDTH = 224;
const LEADS_SOURCE_COLUMN_MIN_WIDTH = 190;
const LEADS_ASSIGNED_COLUMN_MIN_WIDTH = 190;
const LEADS_HEADER_MENU_WIDTH = 300;
const LEADS_HEADER_MENU_SUBMENU_WIDTH = 320;
const LEADS_HEADER_MENU_GAP = 6;
const PURCHASED_PLOT_STATUSES = new Set(["PLOT_SOLD", "TRANSACTION_COMPLETED"]);
const isPurchasedCustomerPlot = (plot, customer, pickupStatus) => {
  if (
    String(plot?.availability || "")
      .trim()
      .toUpperCase() === "SOLD"
  ) {
    return true;
  }
  const booking = customer?.booking;
  if (
    Number(booking?.plotSiteId) === Number(plot?.id) &&
    PURCHASED_PLOT_STATUSES.has(
      String(booking?.status || "")
        .trim()
        .toUpperCase(),
    )
  ) {
    return true;
  }
  const selectedPlotId =
    pickupStatus?.selectedPlot?.id || pickupStatus?.assignedPlot?.id;
  return (
    Number(selectedPlotId) === Number(plot?.id) &&
    PURCHASED_PLOT_STATUSES.has(
      String(
        pickupStatus?.currentStatus ||
          pickupStatus?.workflow?.billing?.status ||
          pickupStatus?.status ||
          "",
      )
        .trim()
        .toUpperCase(),
    )
  );
};
const isTransportWorkflowLocked = (pickupStatus) => {
  if (!pickupStatus) return false;
  const stage = String(pickupStatus.currentStage || "")
    .trim()
    .toLowerCase();
  if (["broker", "billing"].includes(stage)) return true;
  if (stage !== "transport") return false;
  const status = String(
    pickupStatus.currentStatus ||
      pickupStatus.workflow?.transport?.status ||
      pickupStatus.status ||
      "",
  )
    .trim()
    .toUpperCase();
  return Boolean(status && status !== "PICKUP_LOCATION_CAPTURED");
};
const LEADS_DEFAULT_VISIBLE_COLUMNS = [
  "name",
  "email",
  "company",
  "phone",
  "whatsappPhone",
  "aiScore",
  "source",
  "lifecycleStage",
  "webForm",
  "medium",
  "location",
  "pickupLocation",
  "plotAssign",
  "overallPickupStatus",
  "subBrand",
  "tags",
  "assignedTo",
  "createdAt",
  "campaign",
  "callStatus",
  "callifiedAi",
  "callifiedScore",
];
const CALLIFIED_LEAD_COLUMN_KEYS = new Set([
  "campaign",
  "callStatus",
  "callifiedAi",
  "callifiedScore",
]);
const ensureGenericPlotAssignCatalog = (columns) => {
  if (!Array.isArray(columns)) return columns;
  const withoutPlotAssign = columns.filter(
    (column) => column?.key !== "plotAssign",
  );
  const pickupLocationIndex = withoutPlotAssign.findIndex(
    (column) => column?.key === "pickupLocation",
  );
  withoutPlotAssign.splice(
    pickupLocationIndex >= 0
      ? pickupLocationIndex + 1
      : withoutPlotAssign.length,
    0,
    { key: "plotAssign", label: "Plot Assign" },
  );
  return withoutPlotAssign;
};
const ensureGenericOverallStatusCatalog = (columns) => {
  if (!Array.isArray(columns)) return columns;
  const withoutOverallStatus = columns.filter(
    (column) => column?.key !== "overallPickupStatus",
  );
  const plotAssignIndex = withoutOverallStatus.findIndex(
    (column) => column?.key === "plotAssign",
  );
  const pickupLocationIndex = withoutOverallStatus.findIndex(
    (column) => column?.key === "pickupLocation",
  );
  const insertAfter =
    plotAssignIndex >= 0 ? plotAssignIndex : pickupLocationIndex;
  withoutOverallStatus.splice(
    insertAfter >= 0 ? insertAfter + 1 : withoutOverallStatus.length,
    0,
    {
      key: "overallPickupStatus",
      label: "Overall Status",
    },
  );
  return withoutOverallStatus;
};
const ensureGenericStatusCatalog = (columns) => {
  if (!Array.isArray(columns) || columns.some((column) => column?.key === "status")) return columns;
  const sourceIndex = columns.findIndex((column) => column?.key === "source");
  const next = [...columns];
  next.splice(sourceIndex >= 0 ? sourceIndex + 1 : next.length, 0, { key: "status", label: "Status" });
  return next;
};
// Travel Leads intentionally exposes only the vertical's core lead columns.
// Generic's extended Contact fields (for example touch attribution, billing
// state, Job Title, Website, and LinkedIn) must not appear even if a stale
// preference or a failed catalog request supplies those keys.
const TRAVEL_LEAD_COLUMN_KEYS = new Set([
  "email",
  "company",
  "phone",
  "aiScore",
  "source",
  "tags",
  "assignedTo",
  "createdAt",
]);
const TRAVEL_TAXONOMY_FIELD_KEYS = new Set([
  "trip_name",
  "traveler_type",
  "destination",
  "package_code",
]);
const TRAVEL_TAG_LABELS = {
  tmc_registration: "School Trip Registration",
  brochure_request: "Trip Brochure Request",
};
const travelTagLabel = (tag) => TRAVEL_TAG_LABELS[String(tag || "").toLowerCase()] || tag;
const GENERIC_HIDDEN_LEAD_COLUMN_KEYS = new Set();
const GENERIC_HIDDEN_COLUMN_PICKER_KEYS = Object.freeze([]);
const CSV_IMPORT_FIELD_TYPES = {
  aiScore: "number",
  callifiedScore: "number",
  companySize: "number",
  employeeCount: "number",
  noOfEmployee: "number",
  monthlyBudget: "number",
  status: "dropdown",
  callStatus: "dropdown",
  birthDate: "date",
  anniversary: "date",
  createdAt: "date",
  lastUpdated: "date",
  submittedAt: "date",
  website: "url",
  linkedin: "url",
  pageUrl: "url",
  referrerUrl: "url",
  landingPageUrl: "url",
  note: "textarea",
};
const TRAVEL_ADDITIONAL_DEFAULT_FILTER_FIELDS = Object.freeze(["subBrand"]);
// The import mapper must offer CRM fields even when a user has hidden those
// columns from their personal Leads table layout. Keep this catalog separate
// from `leadColumnCatalog`, which is driven by table-column preferences.
const GENERIC_LEAD_IMPORT_DEFAULT_FIELDS = [
  { key: "name", label: "Name", fieldType: "text" },
  { key: "firstName", label: "First Name", fieldType: "text" },
  { key: "lastName", label: "Last Name", fieldType: "text" },
  { key: "email", label: "Email", fieldType: "text" },
  { key: "phone", label: "Phone", fieldType: "text" },
  { key: "whatsappPhone", label: "WhatsApp Number", fieldType: "text" },
  { key: "company", label: "Company", fieldType: "text" },
  { key: "title", label: "Job Title", fieldType: "text" },
  { key: "website", label: "Website URL", fieldType: "url" },
  { key: "linkedin", label: "LinkedIn", fieldType: "url" },
  { key: "industry", label: "Service Type", fieldType: "text" },
  { key: "companySize", label: "No Of Employee", fieldType: "number" },
  { key: "note", label: "Note", fieldType: "textarea" },
  { key: "stateCode", label: "State", fieldType: "text" },
  { key: "status", label: "Status", fieldType: "dropdown" },
  { key: "source", label: "Source", fieldType: "text" },
  { key: "medium", label: "Medium", fieldType: "text" },
  { key: "firstTouchSource", label: "First Touch Source", fieldType: "text" },
  { key: "lastTouchSource", label: "Last Touch Source", fieldType: "text" },
  { key: "tags", label: "Tags", fieldType: "text" },
  { key: "aiScore", label: "Lead Score", fieldType: "number" },
  { key: "webForm", label: "Web Form", fieldType: "text" },
  { key: "location", label: "Location", fieldType: "text" },
  { key: "assignedTo", label: "Sales owner", fieldType: "text" },
  { key: "createdAt", label: "Created", fieldType: "date" },
  { key: "lastUpdated", label: "Last Updated", fieldType: "date" },
  { key: "createdBy", fieldKey: "createdById", label: "Created By", fieldType: "text" },
  { key: "updatedBy", fieldKey: "updatedById", label: "Updated By", fieldType: "text" },
  { key: "pickupLocation", label: "Pickup Location", fieldType: "text" },
  { key: "plotAssign", label: "Plot Assign", fieldType: "text" },
  { key: "overallPickupStatus", label: "Overall Status", fieldType: "text" },
  { key: "subBrand", label: "Sub-brand", fieldType: "text" },
  { key: "campaign", label: "Callified Campaign", fieldType: "text" },
  { key: "callStatus", label: "Callified Status", fieldType: "dropdown" },
  { key: "callifiedAi", label: "Callified AI call", fieldType: "text" },
  { key: "callifiedScore", label: "Callified Score", fieldType: "number" },
];
// Field Config also exposes system fields that are intentionally not all
// rendered as Leads table columns. Keep those fields available in the import
// mapper as well, so the mapper shows the complete Generic CRM field catalog.
const GENERIC_FIELD_CONFIG_SYSTEM_FIELDS = [
  { key: "email", label: "Email", fieldType: "text" },
  { key: "name", label: "Full name", fieldType: "text" },
  { key: "company", label: "Company", fieldType: "text" },
  { key: "title", label: "Job title", fieldType: "text" },
  { key: "phone", label: "Mobile", fieldType: "text" },
  { key: "whatsappPhone", label: "WhatsApp phone", fieldType: "text" },
  { key: "owner", fieldKey: "assignedTo", label: "Sales owner", fieldType: "dropdown" },
  { key: "source", label: "Source", fieldType: "dropdown" },
  { key: "medium", label: "Medium", fieldType: "text" },
  { key: "status", label: "Status", fieldType: "dropdown" },
  { key: "website", label: "Website URL", fieldType: "url" },
  { key: "industry", label: "Industry", fieldType: "text" },
  { key: "companySize", label: "Company size", fieldType: "number" },
  { key: "utm_medium", label: "UTM Medium", fieldType: "text" },
  { key: "utm_source", label: "UTM Source", fieldType: "text" },
  { key: "utm_campaign", label: "UTM Campaign", fieldType: "text" },
  { key: "utm_id", label: "UTM ID", fieldType: "text" },
  { key: "utm_term", label: "UTM Term", fieldType: "text" },
  { key: "utm_content", label: "UTM Content", fieldType: "text" },
  { key: "fbp", label: "FBP", fieldType: "text" },
  { key: "fbc", label: "FBC", fieldType: "text" },
  { key: "gclid", label: "Google Click ID", fieldType: "text" },
  { key: "gbraid", label: "Google Braid ID", fieldType: "text" },
  { key: "wbraid", label: "Google Wbraid ID", fieldType: "text" },
  { key: "fbclid", label: "Meta Click ID", fieldType: "text" },
  { key: "firstTouchSource", label: "First touch source", fieldType: "text" },
  { key: "lastTouchSource", label: "Last touch source", fieldType: "text" },
  { key: "tags", label: "Tags", fieldType: "multiselect" },
  { key: "createdBy", fieldKey: "createdById", label: "Created By", fieldType: "text" },
  { key: "updatedBy", fieldKey: "updatedById", label: "Updated By", fieldType: "text" },
];
const LEADS_COLUMN_DEFAULT_WIDTHS = {
  select: 48,
  name: 240,
  email: 220,
  company: 190,
  phone: 150,
  pageUrl: 180,
  pageTitle: 180,
  pageSource: 170,
  referrerUrl: 180,
  landingPageUrl: 200,
  currentDomain: 190,
  formName: 180,
  location: 280,
  utm_source: 150,
  utm_medium: 150,
  utm_campaign: 170,
  utm_term: 150,
  utm_content: 170,
  gclid: 170,
  fbclid: 170,
  fbc: 170,
  fbp: 170,
  submittedAt: 190,
  browser: 160,
  operatingSystem: 190,
  deviceType: 160,
  aiScore: 118,
  source: LEADS_SOURCE_COLUMN_MIN_WIDTH,
  medium: 150,
  webForm: 170,
  tags: 190,
  campaign: 190,
  callStatus: 190,
  callifiedAi: 122,
  callifiedScore: 128,
  interestedPlotArea: 190,
  pickupLocation: 270,
  plotAssign: 230,
  overallPickupStatus: 250,
  subBrand: 130,
  amount: 130,
  assignedTo: LEADS_ASSIGNED_COLUMN_MIN_WIDTH,
  createdAt: 145,
  status: 130,
  title: 180,
  firstName: 140,
  lastName: 140,
  website: 200,
  linkedin: 180,
  industry: 150,
  companySize: 190,
  note: 220,
  stateCode: 110,
  lastUpdated: 170,
  firstTouchSource: 160,
  lastTouchSource: 160,
  treatmentOfInterest: 180,
  birthDate: 130,
  anniversary: 130,
  gst: 180,
  billingStateCode: 150,
  actions: LEADS_ACTIONS_COLUMN_WIDTH,
};
const LEADS_GENERIC_LABEL_MIN_WIDTHS = {
  pageUrl: 180,
  pageTitle: 180,
  pageSource: 170,
  referrerUrl: 180,
  landingPageUrl: 200,
  currentDomain: 190,
  formName: 180,
  operatingSystem: 190,
};

const inlineBuiltinCellStyle = {
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: "0.35rem",
  width: "100%",
  minWidth: 0,
  minHeight: "1.35rem",
  maxWidth: "100%",
  padding: "0.15rem 0.3rem",
  borderRadius: 4,
};

const inlineBuiltinEmptyStyle = {
  color: "var(--accent-color)",
  fontSize: "0.8rem",
  whiteSpace: "nowrap",
};

const sourceBadgeStyle = {
  display: "inline-flex",
  alignItems: "center",
  minWidth: 0,
  maxWidth: "100%",
  padding: "0.25rem 0.65rem",
  borderRadius: "999px",
  fontSize: "0.75rem",
  fontWeight: 600,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  boxSizing: "border-box",
  backgroundColor: "var(--source-badge-bg, rgba(139, 92, 246, 0.16))",
  color: "var(--source-badge-text, var(--text-primary))",
  border: "1px solid var(--border-color)",
};

const createLeadFieldLabelStyle = {
  display: "block",
  marginBottom: "0.3rem",
  color: "var(--text-secondary)",
  fontSize: "0.78rem",
};
const requiredMarkStyle = {
  color: "var(--danger-color, #ef4444)",
  marginLeft: "0.2rem",
  fontWeight: 700,
};

const compactToolbarButtonStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: "0.3rem",
  fontSize: "0.8rem",
  lineHeight: 1.1,
  whiteSpace: "nowrap",
};

const compactToolbarSurfaceStyle = {
  display: "flex",
  alignItems: "center",
  gap: "0.4rem",
  flexWrap: "wrap",
  rowGap: "0.45rem",
  flex: "1 1 1020px",
  minWidth: 0,
  width: "100%",
  padding: "0.6rem 0.75rem",
  borderRadius: 16,
  border: "1px solid var(--border-color)",
  background: "var(--bg-color)",
  boxShadow: "0 10px 24px rgba(15, 23, 42, 0.06)",
};

const compactToolbarDividerStyle = {
  width: 1,
  alignSelf: "stretch",
  background: "var(--border-color)",
  opacity: 0.8,
  margin: "0 0.1rem",
  flexShrink: 0,
};

function PortalWhenReady({ enabled, target, children }) {
  if (!enabled) return children;
  return target ? createPortal(children, target) : null;
}

function useMediaQuery(query) {
  const readMatch = useCallback(
    () => typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia(query).matches,
    [query],
  );
  const [matches, setMatches] = useState(readMatch);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mediaQuery = window.matchMedia(query);
    const updateMatch = () => setMatches(mediaQuery.matches);
    updateMatch();
    mediaQuery.addEventListener?.("change", updateMatch);
    return () => mediaQuery.removeEventListener?.("change", updateMatch);
  }, [query]);

  return matches;
}

const LEAD_TAG_LIMIT = 50;
const LEAD_TAG_MAX_LENGTH = 80;
const DEFAULT_LEAD_TAG_COLOR = "#4f46e5";

function normalizeLeadTags(raw) {
  if (!raw) return [];
  let values = raw;
  if (typeof raw === "string") {
    try {
      values = JSON.parse(raw);
    } catch (_e) {
      values = raw.split(",");
    }
  }
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const tags = [];
  for (const value of values) {
    const tag = String(value || "").trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

function cleanLeadTagInput(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  return stripDangerousTags(text).value.slice(0, LEAD_TAG_MAX_LENGTH);
}

function removeLeadTagFromList(rawTags, tagKey) {
  const currentTags = normalizeLeadTags(rawTags);
  const nextTags = currentTags.filter((tag) => tag.toLowerCase() !== tagKey);
  return nextTags.length === currentTags.length ? null : nextTags;
}

function LeadTagsCell({
  lead,
  options,
  onSave,
  onCreateTag,
  onDeleteTag,
  onMore,
  compact = false,
  canEdit = true,
  labelForTag = (tag) => tag,
  colorForTag = () => "",
  genericCrm = false,
}) {
  const tags = normalizeLeadTags(lead.tags);
  const visibleTags = compact && tags.length > 0 ? tags.slice(-1) : tags;
  const hiddenTagCount = tags.length - visibleTags.length;
  const [open, setOpen] = useState(false);
  const [draftTags, setDraftTags] = useState(tags);
  const [panel, setPanel] = useState(options.length > 0 ? "search" : "create");
  const [searchQuery, setSearchQuery] = useState("");
  const [newTagInput, setNewTagInput] = useState("");
  const [newTagColor, setNewTagColor] = useState(DEFAULT_LEAD_TAG_COLOR);
  const [creatingTag, setCreatingTag] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingTag, setDeletingTag] = useState("");
  const [hovered, setHovered] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState(null);
  const [popoverReady, setPopoverReady] = useState(false);
  const triggerRef = useRef(null);
  const popoverRef = useRef(null);
  const optionKeySet = useMemo(
    () => new Set(options.map((tag) => tag.toLowerCase())),
    [options],
  );

  useEffect(() => {
    if (!open) {
      setDraftTags(normalizeLeadTags(lead.tags));
      setPanel(options.length > 0 ? "search" : "create");
      setSearchQuery("");
      setNewTagInput("");
      setNewTagColor(DEFAULT_LEAD_TAG_COLOR);
      setCreatingTag(false);
      setDeletingTag("");
      setPopoverReady(false);
      setPopoverStyle(null);
    }
  }, [open, lead.tags, options.length]);

  useLayoutEffect(() => {
    if (!open) return undefined;

    const place = () => {
      const triggerRect = triggerRef.current?.getBoundingClientRect();
      if (!triggerRect) return;

      const viewportPadding = 8;
      const gap = 6;
      const preferredWidth = genericCrm ? 320 : 360;
      const width = Math.min(
        preferredWidth,
        Math.max(0, window.innerWidth - viewportPadding * 2),
      );
      const maxLeft = Math.max(
        viewportPadding,
        window.innerWidth - width - viewportPadding,
      );
      const popoverHeight =
        popoverRef.current?.getBoundingClientRect().height || 0;
      const availableBelow =
        window.innerHeight - triggerRect.bottom - gap - viewportPadding;
      const availableAbove = triggerRect.top - gap - viewportPadding;
      const shouldOpenAbove =
        popoverHeight > availableBelow && availableAbove > availableBelow;

      let top = shouldOpenAbove
        ? triggerRect.top - popoverHeight - gap
        : triggerRect.bottom + gap;
      if (
        popoverHeight > 0 &&
        top + popoverHeight > window.innerHeight - viewportPadding
      ) {
        top = window.innerHeight - viewportPadding - popoverHeight;
      }

      setPopoverStyle({
        top: Math.max(viewportPadding, top),
        left: Math.min(Math.max(viewportPadding, triggerRect.left), maxLeft),
        width,
        maxHeight: Math.max(120, window.innerHeight - viewportPadding * 2),
      });
      setPopoverReady(true);
    };

    setPopoverReady(false);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, panel, draftTags.length, searchQuery, newTagInput, genericCrm]);

  const addDraftTag = (raw) => {
    const tag = cleanLeadTagInput(raw);
    if (!tag) return;
    setDraftTags((prev) => {
      if (prev.length >= LEAD_TAG_LIMIT) return prev;
      const exists = prev.some(
        (current) => current.toLowerCase() === tag.toLowerCase(),
      );
      if (exists) return prev;
      return [...prev, tag];
    });
  };

  const removeDraftTag = (tag) => {
    setDraftTags((prev) => prev.filter((current) => current !== tag));
  };

  const applyExistingTag = (tag) => {
    addDraftTag(tag);
    setSearchQuery("");
  };

  const createNewTag = async () => {
    const tag = cleanLeadTagInput(newTagInput);
    if (!tag || exactNewTagMatch || creatingTag) return;
    setCreatingTag(true);
    try {
      const created = onCreateTag
        ? await onCreateTag(tag, newTagColor)
        : { name: tag };
      addDraftTag(created?.name || tag);
      setNewTagInput("");
      setNewTagColor(DEFAULT_LEAD_TAG_COLOR);
    } catch (_error) {
      // Keep the draft in place so the user can retry the catalog creation.
    } finally {
      setCreatingTag(false);
    }
  };

  const deleteSavedTag = async (tag) => {
    const normalizedTag = cleanLeadTagInput(tag);
    if (!canEdit || !normalizedTag || !onDeleteTag) return false;
    const tagKey = normalizedTag.toLowerCase();
    if (deletingTag === tagKey) return false;
    setDeletingTag(tagKey);
    try {
      const deleted = await onDeleteTag(lead, normalizedTag);
      if (deleted) {
        setDraftTags((prev) =>
          prev.filter((current) => current.toLowerCase() !== tagKey),
        );
      }
      return deleted;
    } finally {
      setDeletingTag("");
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave(lead, "tags", draftTags);
      setOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    setDraftTags(tags);
    setSearchQuery("");
    setNewTagInput("");
    setNewTagColor(DEFAULT_LEAD_TAG_COLOR);
    setPanel(options.length > 0 ? "search" : "create");
    setOpen(false);
  };

  const trimmedSearch = searchQuery.trim();
  const optionRows = options.filter((tag) => {
    if (!tag) return false;
    if (!trimmedSearch) return true;
    return tag.toLowerCase().includes(trimmedSearch.toLowerCase());
  });
  const trimmedNewTag = newTagInput.trim();
  const exactNewTagMatch =
    trimmedNewTag &&
    options.some((tag) => tag.toLowerCase() === trimmedNewTag.toLowerCase());

  return (
    <div
      ref={triggerRef}
      className="lead-tags-cell"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={(e) => {
        e.stopPropagation();
        if (canEdit) setOpen(true);
      }}
    >
      <div
        className="lead-tags-display"
        title={tags.map(labelForTag).join(", ") || (canEdit ? "Add travel tags" : "No travel tags")}
      >
        {tags.length === 0 ? (
          <span
            style={{
              ...inlineBuiltinEmptyStyle,
              color: canEdit ? undefined : "var(--text-secondary)",
            }}
          >
            {canEdit ? "+ Click to add" : "—"}
          </span>
        ) : (
          <>
            {visibleTags.map((tag) => (
              <span
                key={tag}
                className="lead-tag-chip"
                style={colorForTag(tag) ? {
                  background: colorForTag(tag),
                  borderColor: colorForTag(tag),
                  color: tagTextColor(colorForTag(tag)),
                } : undefined}
              >
                {labelForTag(tag)}
              </span>
            ))}
            {compact && hiddenTagCount > 0 && (
              <button
                type="button"
                className="lead-tag-overflow"
                aria-label={`View all tags for ${lead.name || "lead"}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onMore?.(lead);
                }}
              >
                +{hiddenTagCount} More
              </button>
            )}
          </>
        )}
      </div>
      {canEdit && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(true);
          }}
          aria-label={`Edit Tags for ${lead.name || "lead"}`}
          title="Edit Tags"
          style={{
            ...actionIconBtn,
            flexShrink: 0,
            padding: 2,
            opacity: hovered ? 0.85 : 0,
            pointerEvents: hovered ? "auto" : "none",
            transition: "opacity 0.15s ease",
          }}
        >
          <Pencil size={12} />
        </button>
      )}
      {open &&
        createPortal(
          <>
            <div
              style={{ position: "fixed", inset: 0, zIndex: 80 }}
              onMouseDown={(e) => {
                e.stopPropagation();
                cancel();
              }}
            />
            <div
              role="dialog"
              aria-label={`Edit Tags for ${lead.name || "lead"}`}
              className={`card lead-tags-popover${genericCrm ? " lead-tags-popover--generic" : ""}`}
              ref={popoverRef}
              style={{
                position: "fixed",
                top: popoverStyle?.top || 0,
                left: popoverStyle?.left || 0,
                width: popoverStyle?.width || 360,
                maxWidth: "calc(100vw - 16px)",
                maxHeight: popoverStyle?.maxHeight || "calc(100vh - 16px)",
                overflowY: "auto",
                zIndex: 81,
                visibility: popoverReady ? "visible" : "hidden",
                transition: "none",
                transform: "none",
                animation: "none",
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                className="lead-tags-mode-switch"
                role="group"
                aria-label="Tag options"
              >
                <button
                  type="button"
                  className={`lead-tags-mode-button${panel === "search" ? " lead-tags-mode-button--active" : ""}`}
                  aria-pressed={panel === "search"}
                  onClick={() => setPanel("search")}
                >
                  <Search size={13} />
                  Search existing
                </button>
                <button
                  type="button"
                  className={`lead-tags-mode-button${panel === "create" ? " lead-tags-mode-button--active" : ""}`}
                  aria-pressed={panel === "create"}
                  onClick={() => setPanel("create")}
                >
                  <Plus size={13} />
                  Add new
                </button>
              </div>
              {draftTags.length > 0 && (
                <div
                  className="lead-tags-draft-list"
                  aria-label="Selected tags"
                >
                {draftTags.map((tag) => (
                    <span
                      key={tag}
                      className="lead-tag-chip lead-tag-chip--selected"
                      style={colorForTag(tag) ? {
                        background: colorForTag(tag),
                        borderColor: colorForTag(tag),
                        color: tagTextColor(colorForTag(tag)),
                      } : undefined}
                    >
                      <span className="lead-tag-chip__label">{labelForTag(tag)}</span>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => removeDraftTag(tag)}
                          aria-label={`Remove ${tag} from this lead`}
                          className="lead-tag-chip-action lead-tag-chip-action--remove"
                        >
                          <X size={12} />
                        </button>
                      )}
                      {canEdit && optionKeySet.has(tag.toLowerCase()) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSavedTag(tag);
                          }}
                          aria-label={`Delete saved tag ${tag}`}
                          title={`Delete saved tag ${tag}`}
                          className="lead-tag-chip-action lead-tag-chip-action--delete"
                          disabled={saving || deletingTag === tag.toLowerCase()}
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
              {panel === "search" ? (
                <>
                  <label
                    className="lead-tags-label"
                    htmlFor={`lead-tags-search-${lead.id}`}
                  >
                    Search saved tags
                  </label>
                  <div className="lead-tags-search-row">
                    <input
                      id={`lead-tags-search-${lead.id}`}
                      className="input-field"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search saved tags"
                      autoFocus
                      onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        if (optionRows.length > 0) {
                          applyExistingTag(optionRows[0]);
                        }
                      }}
                    />
                  </div>
                  <div
                    className="lead-tags-search-list"
                    aria-label="Available tags"
                  >
                    {options.length === 0 ? (
                      <span className="lead-tags-search-empty">
                        No saved tags yet. Switch to Add new to create the first
                        one.
                      </span>
                    ) : optionRows.length === 0 ? (
                      trimmedSearch ? (
                        <div className="lead-tags-search-empty">
                          <span>No matching saved tags.</span>
                          <button
                            type="button"
                            className="lead-tags-inline-link"
                            onClick={() => {
                              setPanel("create");
                              setNewTagInput(trimmedSearch);
                            }}
                          >
                            Create &quot;{trimmedSearch}&quot;
                          </button>
                        </div>
                      ) : (
                        <span className="lead-tags-search-empty">
                          All saved tags on this lead are already selected.
                        </span>
                      )
                    ) : (
                      optionRows.map((tag) => {
                        const tagKey = tag.toLowerCase();
                        const deletingThisTag = deletingTag === tagKey;
                        return (
                          <div key={tag} className="lead-tags-option-row">
                            {canEdit && (
                              <button
                                type="button"
                                className="lead-tags-option"
                                onClick={() => applyExistingTag(tag)}
                              >
                                {onCreateTag && (
                                  <span
                                    className="lead-tags-option-color"
                                    style={{ backgroundColor: colorForTag(tag) || DEFAULT_LEAD_TAG_COLOR }}
                                    aria-hidden="true"
                                  />
                                )}
                                {tag}
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                className="lead-tags-option-delete"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  deleteSavedTag(tag);
                                }}
                                aria-label={`Delete saved tag ${tag}`}
                                title={`Delete saved tag ${tag}`}
                                disabled={saving || deletingThisTag}
                              >
                                <Trash2 size={11} />
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  <div className="lead-tags-create-tip">
                    Search saved tags and click one to apply it.
                  </div>
                </>
              ) : (
                <>
                  <label
                    className="lead-tags-label"
                    htmlFor={`lead-tags-new-${lead.id}`}
                  >
                    Add a new tag
                  </label>
                  <form
                    className="lead-tags-input-row"
                    onSubmit={(e) => {
                      e.preventDefault();
                      createNewTag();
                    }}
                  >
                    <input
                      id={`lead-tags-new-${lead.id}`}
                      className="input-field"
                      value={newTagInput}
                      onChange={(e) => setNewTagInput(e.target.value)}
                      placeholder="Type a new tag"
                      maxLength={LEAD_TAG_MAX_LENGTH}
                      autoFocus
                    />
                    {onCreateTag && (
                      <label className="lead-tags-color-picker" title="Choose tag color">
                        <input
                          type="color"
                          value={newTagColor}
                          onChange={(e) => setNewTagColor(e.target.value)}
                          aria-label="New tag color"
                        />
                        <span style={{ backgroundColor: newTagColor }} aria-hidden="true" />
                      </label>
                    )}
                    <button
                      type="submit"
                      className="lead-tags-add-button"
                      aria-label="Add new tag"
                      disabled={creatingTag || Boolean(exactNewTagMatch)}
                    >
                      <Plus size={14} />
                    </button>
                  </form>
                  <div className="lead-tags-create-tip">
                    Add a new tag here, then click Save to apply it to this
                    lead.
                  </div>
                  {trimmedNewTag && exactNewTagMatch && (
                    <div className="lead-tags-search-empty">
                      That tag already exists in saved tags. Use Search existing
                      if you want to apply it from the catalog.
                    </div>
                  )}
                </>
              )}
              <div className="lead-tags-popover-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={cancel}
                  disabled={saving}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={save}
                  disabled={saving || creatingTag}
                >
                  Save
                </button>
              </div>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}

const leadSourceLabel = (lead, isGeneric = false) =>
  // Keep the displayed Source aligned with the field used by the Source
  // filter. Web-form provenance is only a fallback for legacy rows without a
  // stored source; the separate Web Form column identifies the submitted form.
  lead?.source ||
  (isGeneric && lead?.webFormSubmissions?.length ? "website-form" : "") ||
  lead?.firstTouchSource ||
  lead?.submitSource ||
  lead?.submittedSource ||
  lead?.customFields?.submit_source ||
  lead?.customFields?.submitSource ||
  lead?.customFields?.lead_source ||
  lead?.customFields?.leadSource ||
  "Organic";
// Web Form column (generic Leads table only): name of the latest web form
// the lead submitted, via contact.webFormSubmissions[0]. Empty string when
// the lead never came through a form (cell renders "—").
const leadWebFormName = (lead) =>
  lead?.genericImportData?.__restoreTracking?.webForm ||
  lead?.webFormSubmissions?.[0]?.webForm?.name ||
  lead?.genericImportData?.webForm ||
  lead?.genericImportData?.formName ||
  (["website-form", "Landing Page"].includes(lead?.source)
    ? "Landing Page"
    : "");
const leadTrackingMetadata = (lead) => {
  const raw = lead?.webFormSubmissions?.[0]?.payloadJson;
  let metadata = {};
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    metadata = parsed?._meta?.tracking || {};
  } catch (_err) {
    metadata = {};
  }
  const restoredTracking = lead?.genericImportData?.__restoreTracking || {};
  metadata = { ...(lead?.genericImportData || {}), ...metadata, ...restoredTracking };
  const touchpoint = lead?.touchpoints?.[0];
  if (!touchpoint) return metadata;
  return {
    ...metadata,
    utm_source: metadata.utm_source || touchpoint.source || "",
    utm_medium: metadata.utm_medium || touchpoint.medium || "",
    utm_campaign: metadata.utm_campaign || touchpoint.utmCampaign || "",
    utm_term: metadata.utm_term || touchpoint.utmTerm || "",
    utm_content: metadata.utm_content || touchpoint.utmContent || "",
    ...restoredTracking,
  };
};
// First/Last name columns (generic Leads table only): pure derivation of
// Contact.name — first whitespace-separated token vs the remainder. Single
// token → last name empty (cell renders "—"). No schema backing needed.
const splitLeadName = (fullName) => {
  const parts = String(fullName || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return { firstName: "", lastName: "" };
  if (parts.length === 1) return { firstName: parts[0], lastName: "" };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
};
// <input type="date"> needs exactly YYYY-MM-DD — slice it off ISO strings.
const toDateInputValue = (value) => {
  const match = String(value || "").match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
};
// Reject all C0 controls (NUL/BEL/etc.) + DEL. \t \n \r are intentionally
// included  text inputs shouldn't carry them either, and any paste-from-
// malicious-source typically smuggles via NUL or BEL. Detecting control
// chars requires control chars in the pattern; the eslint rule is for
// preventing accidental control chars, so disable it here intentionally.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1F\x7F]/;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/;
function getGenericInlineEmailError(rawValue) {
  const value = String(rawValue || "").trim();
  if (!value) return "";

  const parts = value.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return "Email must contain one @ symbol with text before and after it (e.g. name@example.com).";
  }

  const [localPart, domain] = parts;
  const unsupportedLocalCharacter = localPart.match(/[^A-Z0-9._-]/i)?.[0];
  if (unsupportedLocalCharacter) {
    if (/\s/.test(unsupportedLocalCharacter)) {
      return "Spaces are not allowed in an email address. Enter an address like name@example.com.";
    }
    return "Please enter a valid email address (e.g. name@example.com).";
  }
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return "A dot before @ cannot be first, last, or repeated. Enter an address like first.last@gmail.com.";
  }
  const unsupportedDomainCharacter = domain.match(/[^A-Z0-9.-]/i)?.[0];
  if (unsupportedDomainCharacter) {
    return `The character "${unsupportedDomainCharacter}" is not allowed after @. Use only letters, numbers, hyphens, and dots in the domain (e.g. name@gmail.com).`;
  }

  const domainParts = domain.split(".");
  if (domainParts.length < 2) {
    return "Email domain must include an ending such as .com or .in (e.g. name@example.com).";
  }
  if (domainParts.some((part) => !part)) {
    return "Email domain cannot contain consecutive dots or a dot at the beginning or end.";
  }
  if (domainParts.some((part) => part.startsWith("-") || part.endsWith("-"))) {
    return "Email domain labels cannot begin or end with a hyphen.";
  }
  if (!/^[A-Z]{2,}$/i.test(domainParts.at(-1))) {
    return "Email must end with a valid domain extension such as .com or .in.";
  }

  return "";
}
const stripDangerousTags = (str) => {
  const DANGEROUS_TAG_RE =
    /<(script|iframe|object|embed|style|link|meta|form|svg|img|video|audio|source|applet|base|input|textarea)[^>]*>/gi;
  const stripped = str.replace(DANGEROUS_TAG_RE, "");
  return { value: stripped, stripped: stripped !== str };
};

const plainTextLeadNote = (value) => {
  const input = String(value ?? "");
  if (!input) return "";
  return richTextToPlainText(
    input
      .replace(/<br\s*\/?\s*>/gi, " ")
      .replace(/<\/(?:blockquote|div|h[1-6]|li|p)>/gi, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
};

const countryDisplayNames = typeof Intl.DisplayNames === "function"
  ? new Intl.DisplayNames(["en"], { type: "region" })
  : null;

const countryFlag = (iso2) => String(iso2 || "")
  .toUpperCase()
  .replace(/[A-Z]/g, (letter) =>
    String.fromCodePoint(127397 + letter.charCodeAt(0)));

// The embedded Generic web form and Create Lead now draw from the same
// international calling-code source. Some countries share a calling code;
// keep the library's primary (lowest-priority) country for that code because
// Create Lead stores the dial code separately, not the ISO country.
const countryByDialCode = new Map();
phoneCountryData
  .slice()
  .sort((left, right) => (left.priority || 0) - (right.priority || 0))
  .forEach((country) => {
    const code = `+${country.dialCode}`;
    if (countryByDialCode.has(code)) return;
    const iso = country.iso2.toUpperCase();
    countryByDialCode.set(code, {
      code,
      iso,
      country: countryDisplayNames?.of(iso) || iso,
      flag: countryFlag(iso),
    });
  });

const COUNTRY_CODES = Array.from(countryByDialCode.values())
  .sort((left, right) => Number(left.code.slice(1)) - Number(right.code.slice(1)));

// Keep Create Lead phone validation aligned with the embedded web form's
// country rules. Values are national-number digit bounds; the selected
// country code is prepended only after validation.
const LEAD_PHONE_RULES = {
  "+1": [10, 10],
  "+44": [9, 10],
  "+91": [10, 10],
  "+61": [9, 9],
  "+33": [9, 9],
  "+49": [10, 11],
  "+39": [9, 10],
  "+34": [9, 9],
  "+81": [9, 10],
  "+86": [11, 11],
  "+55": [10, 11],
  "+27": [9, 9],
  "+971": [9, 9],
  "+65": [8, 8],
  "+60": [9, 10],
};
const getLeadPhoneRule = (countryCode) =>
  LEAD_PHONE_RULES[countryCode] || [7, 15];

const GENERIC_PHONE_COUNTRY_BY_ISO = Object.fromEntries(
  phoneCountryData.map((country) => [
    country.iso2.toUpperCase(),
    `+${country.dialCode}`,
  ]),
);

function fetchJsonWithTimeout(url, timeoutMs) {
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), timeoutMs)
    : null;
  return fetch(url, {
    headers: { Accept: "application/json" },
    signal: controller?.signal,
  })
    .then((response) => {
      if (!response.ok) throw new Error("country lookup failed");
      return response.json();
    })
    .finally(() => {
      if (timer) window.clearTimeout(timer);
    });
}

function detectGenericPhoneCountryCode() {
  // Browser geolocation is meaningful only in a secure browser context. This
  // also keeps non-browser/test environments from making external lookups.
  if (typeof window === "undefined" || window.isSecureContext !== true) {
    return Promise.resolve(null);
  }
  const lookupIpCountry = () =>
    fetchJsonWithTimeout("https://ipapi.co/json/", 2500).then(
      (result) => result?.country_code,
    );

  const lookupLocationCountry = () =>
    new Promise((resolve, reject) => {
      if (
        !navigator.geolocation ||
        typeof navigator.geolocation.getCurrentPosition !== "function"
      ) {
        reject(new Error("location unavailable"));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords || {};
          fetchJsonWithTimeout(
            `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=3&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`,
            3000,
          ).then((result) => resolve(result?.address?.country_code), reject);
        },
        reject,
        { enableHighAccuracy: false, timeout: 3000, maximumAge: 86_400_000 },
      );
    });

  return lookupLocationCountry()
    .catch(() => lookupIpCountry())
    .then(
      (iso) =>
        GENERIC_PHONE_COUNTRY_BY_ISO[String(iso || "").toUpperCase()] || null,
    )
    .catch(() => null);
}

function LeadCallStatusHelp({ lead, maxRetries = 3, retryEnabled = true }) {
  const source = lead.callifiedLeadStatusSource;
  const reason = lead.callifiedLeadStatusReason;
  const updatedAt = lead.callifiedLeadStatusUpdatedAt;
  const sourceLabel =
    source === "gemini"
      ? "Gemini AI"
      : source === "transcripts_api"
        ? "callified_Transcripts"
        : source === "score"
        ? "Callified score / appointment"
        : source === "manual"
          ? (reason === "Manual call in progress." ? "Manual call" : "Manual override")
          : source === "auto_dial"
            ? "Auto-dial"
            : source || "Unknown";
  const parts = [`Basis: ${sourceLabel}`];
  if (reason) parts.push(`Reason: ${reason}`);
  if (
    [CALL_STATUS.DNP, CALL_STATUS.PENDING].includes(
      normalizeCallStatus(lead.callifiedLeadStatus),
    ) &&
    typeof lead.callifiedDnpRetryCount === "number"
  ) {
    parts.push(`Retry: ${lead.callifiedDnpRetryCount}/${maxRetries}`);
    if (retryEnabled && lead.callifiedDnpRetryCount < maxRetries && lead.callifiedDnpNextRetryAt) {
      parts.push(`Next retry: ${formatTimestamp(lead.callifiedDnpNextRetryAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" })}`);
    }
  }
  if (updatedAt) {
    try {
      const d = new Date(updatedAt);
      if (!Number.isNaN(d.getTime())) {
        parts.push(
          `Updated: ${formatTimestamp(d, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`,
        );
      }
    } catch (_) {
      /* ignore */
    }
  }
  return <SettingsHelp label={`Callified status for ${lead.name || "lead"}`}>
    {parts.map((part) => <div key={part}>{part}</div>)}
  </SettingsHelp>;
}

// Canonical call-status values for the generic CRM "Callified Status" column.
// Legacy "hot" / "cold" values are mapped forward so existing rows render
// correctly without a data migration.
const CALL_STATUS = {
  YET_TO_CALL: "yet_to_call",
  CONNECTED: "connected",
  DNP: "dnp",
  PENDING: "pending",
  QUALIFIED: "qualified",
  JUNK: "junk",
};

const CALL_STATUS_OPTIONS = [
  {
    value: CALL_STATUS.QUALIFIED,
    label: "Qualified",
    color: "#fff",
    bg: "#22c55e",
  },
  { value: CALL_STATUS.JUNK, label: "Junk", color: "#fff", bg: "#ef4444" },
  { value: CALL_STATUS.DNP, label: "DNP", color: "#fff", bg: "#6b7280" },
  {
    value: CALL_STATUS.PENDING,
    label: "Pending",
    color: "#fff",
    bg: "#8b5cf6",
  },
  {
    value: CALL_STATUS.CONNECTED,
    label: "Connecting",
    color: "#fff",
    bg: "#f59e0b",
  },
  {
    value: CALL_STATUS.YET_TO_CALL,
    label: "New",
    color: "var(--text-secondary)",
    bg: "var(--surface-hover)",
  },
];

function normalizeCallStatus(raw) {
  if (!raw) return CALL_STATUS.YET_TO_CALL;
  const s = String(raw).toLowerCase().trim().replace(/\s+/g, "_");
  if (s === "hot" || s.includes("qualified")) return CALL_STATUS.QUALIFIED;
  if (s === "cold" || s.includes("junk")) return CALL_STATUS.JUNK;
  if (s.includes("pending") || s.includes("follow_up") || s.includes("unclear"))
    return CALL_STATUS.PENDING;
  if (s.includes("dnp") || s.includes("not_picked") || s.includes("no_answer"))
    return CALL_STATUS.DNP;
  if (
    s.includes("connected") ||
    s.includes("in_progress") ||
    s.includes("calling")
  )
    return CALL_STATUS.CONNECTED;
  if (s.includes("yet")) return CALL_STATUS.YET_TO_CALL;
  return CALL_STATUS.YET_TO_CALL;
}

const CALLIFIED_STATUS_FIELDS = [
  "callifiedLeadStatus",
  "callifiedLeadStatusSource",
  "callifiedLeadStatusReason",
  "callifiedLeadStatusUpdatedAt",
];

function mergeCallifiedStatusFields(current, incoming) {
  if (!current || !incoming) return current;
  const currentUpdatedAt = Date.parse(current.callifiedLeadStatusUpdatedAt || "");
  const incomingUpdatedAt = Date.parse(incoming.callifiedLeadStatusUpdatedAt || "");
  if (
    Number.isFinite(currentUpdatedAt) &&
    (!Number.isFinite(incomingUpdatedAt) || currentUpdatedAt > incomingUpdatedAt)
  ) {
    return current;
  }
  const updates = {};
  CALLIFIED_STATUS_FIELDS.forEach((field) => {
    if (incoming[field] !== undefined) updates[field] = incoming[field];
  });
  return Object.keys(updates).length ? { ...current, ...updates } : current;
}

function getCallStatusMeta(raw) {
  const normalized = normalizeCallStatus(raw);
  return (
    CALL_STATUS_OPTIONS.find((o) => o.value === normalized) ||
    CALL_STATUS_OPTIONS.find((o) => o.value === CALL_STATUS.YET_TO_CALL)
  );
}

function RetryTimingControls({
  prefix,
  mode,
  onModeChange,
  intervalMinutes,
  onIntervalChange,
  dayInterval,
  onDayIntervalChange,
  timeLocal,
  onTimeLocalChange,
  timezone,
  disabled,
}) {
  const days = Math.floor(intervalMinutes / 1440);
  const hours = Math.floor((intervalMinutes % 1440) / 60);
  const minutes = intervalMinutes % 60;
  const clampDelay = (nextDays, nextHours, nextMinutes) =>
    Math.max(
      5,
      Math.min(30 * 1440, nextDays * 1440 + nextHours * 60 + nextMinutes),
    );
  const fieldStyle = {
    width: "100%",
    padding: "0.5rem 0.6rem",
    borderRadius: "8px",
    border: "1px solid var(--border-color)",
    background: "var(--surface)",
    color: "var(--text-primary)",
    fontSize: "0.82rem",
  };
  const labelStyle = {
    display: "block",
    fontSize: "0.72rem",
    color: "var(--text-secondary)",
    marginBottom: "0.25rem",
  };

  return (
    <div
      className="call-settings-schedule"
      style={{
        border: "1px solid var(--border-color)",
        borderRadius: "10px",
        padding: "0.75rem",
        background: "color-mix(in srgb, var(--surface) 82%, transparent)",
      }}
    >
      <div
        className="call-settings-segmented"
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: "0.3rem",
          padding: "0.2rem",
          borderRadius: "9px",
          background: "var(--surface-hover)",
          marginBottom: "0.75rem",
        }}
      >
        {[
          { value: "delay", label: "After a delay" },
          { value: "scheduled", label: "Scheduled time" },
        ].map((option) => (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={mode === option.value}
            onClick={() => onModeChange(option.value)}
            style={{
              border:
                mode === option.value
                  ? "1px solid var(--primary-color, var(--accent-color))"
                  : "1px solid transparent",
              borderRadius: "7px",
              padding: "0.45rem",
              cursor: disabled ? "not-allowed" : "pointer",
              background:
                mode === option.value ? "var(--surface)" : "transparent",
              color:
                mode === option.value
                  ? "var(--primary-color, var(--accent-color))"
                  : "var(--text-secondary)",
              fontWeight: 600,
              fontSize: "0.78rem",
            }}
          >
            {option.label}
          </button>
        ))}
      </div>

      {mode === "delay" ? (
        <>
          <div
            style={{
              fontSize: "0.78rem",
              fontWeight: 600,
              color: "var(--text-primary)",
              marginBottom: "0.55rem",
            }}
          >
            Retry after {days ? `${days}d ` : ""}
            {hours}h {minutes}m
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
              gap: "0.5rem",
            }}
          >
            <div>
              <label htmlFor={`${prefix}-delay-days`} style={labelStyle}>
                Days
              </label>
              <input
                id={`${prefix}-delay-days`}
                type="number"
                min={0}
                max={30}
                value={days}
                disabled={disabled}
                onChange={(e) =>
                  onIntervalChange(
                    clampDelay(
                      Math.max(0, Number(e.target.value) || 0),
                      hours,
                      minutes,
                    ),
                  )
                }
                style={fieldStyle}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-delay-hours`} style={labelStyle}>
                Hours
              </label>
              <input
                id={`${prefix}-delay-hours`}
                type="number"
                min={0}
                max={23}
                value={hours}
                disabled={disabled}
                onChange={(e) =>
                  onIntervalChange(
                    clampDelay(
                      days,
                      Math.max(0, Math.min(23, Number(e.target.value) || 0)),
                      minutes,
                    ),
                  )
                }
                style={fieldStyle}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-delay-minutes`} style={labelStyle}>
                Minutes
              </label>
              <input
                id={`${prefix}-delay-minutes`}
                type="number"
                min={0}
                max={59}
                value={minutes}
                disabled={disabled}
                onChange={(e) =>
                  onIntervalChange(
                    clampDelay(
                      days,
                      hours,
                      Math.max(0, Math.min(59, Number(e.target.value) || 0)),
                    ),
                  )
                }
                style={fieldStyle}
              />
            </div>
          </div>
        </>
      ) : (
        <>
          <div
            style={{
              fontSize: "0.78rem",
              fontWeight: 600,
              color: "var(--text-primary)",
              marginBottom: "0.55rem",
            }}
          >
            Retry every {dayInterval} day{dayInterval === 1 ? "" : "s"} at{" "}
            {timeLocal}
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns:
                "repeat(auto-fit, minmax(min(100%, 110px), 1fr))",
              gap: "0.5rem",
            }}
          >
            <div>
              <label htmlFor={`${prefix}-day-interval`} style={labelStyle}>
                Every N days
              </label>
              <input
                id={`${prefix}-day-interval`}
                type="number"
                min={1}
                max={30}
                value={dayInterval}
                disabled={disabled}
                onChange={(e) =>
                  onDayIntervalChange(
                    Math.max(1, Math.min(30, Number(e.target.value) || 1)),
                  )
                }
                style={fieldStyle}
              />
            </div>
            <div>
              <label htmlFor={`${prefix}-time-local`} style={labelStyle}>
                Time of day
              </label>
              <input
                id={`${prefix}-time-local`}
                type="time"
                value={timeLocal}
                disabled={disabled}
                onChange={(e) => onTimeLocalChange(e.target.value)}
                style={fieldStyle}
              />
            </div>
          </div>
          <p style={labelStyle}>Workspace timezone: {timezone}</p>
        </>
      )}
    </div>
  );
}

function BuiltInInlineCellEditor({
  lead,
  field,
  label,
  value,
  type = "text",
  options = [],
  onSave,
  required = false,
  renderValue = null,
  editOnDisplayClick = true,
  showEditButton = true,
  disableTruncation = false,
  alwaysSelect = false,
  retainCurrentOption = false,
  onEdit = null,
  validateName = false,
  validateValue,
  onValidationError,
  afterEdit = null,
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [saving, setSaving] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const [validationError, setValidationError] = useState("");
  const lastRejectedNameRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    setDraft(value ?? "");
  }, [value]);

  useEffect(() => {
    if (editing && inputRef.current) inputRef.current.focus();
  }, [editing]);

  const copyable = (field === "email" || field === "phone") && value;
  const handleCopy = async (event) => {
    event.stopPropagation();
    try {
      await copyToClipboard(String(value));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Keep the inline editor usable if the browser blocks clipboard access.
    }
  };

  const save = async (nextValue = draft) => {
    const normalized =
      type === "select" ? nextValue : String(nextValue || "").trim();
    if (required && !normalized) return;
    const nextError = validateValue?.(normalized) || "";
    if (nextError) {
      setValidationError(nextError);
      return;
    }
    setValidationError("");
    if (normalized === (value ?? "")) {
      setEditing(false);
      return;
    }
    if (validateName && !LEAD_NAME_RE.test(normalized)) {
      if (lastRejectedNameRef.current !== normalized) {
        onValidationError?.("Use letters A–Z and spaces only. Remove numbers and symbols such as hyphens (-) or apostrophes (').");
        lastRejectedNameRef.current = normalized;
      }
      return;
    }
    lastRejectedNameRef.current = null;
    setSaving(true);
    try {
      const saved = await onSave(lead, field, normalized);
      if (saved === false) return;
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  if (!editing && !(type === "select" && alwaysSelect)) {
    const isEmpty = value === null || value === undefined || value === "";
    return (
      <span
        className="inline-cell-editor-display"
        onClick={editOnDisplayClick ? () => {
          if (onEdit) onEdit(lead, field);
          else setEditing(true);
        } : undefined}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        title={
          isEmpty
            ? editOnDisplayClick
              ? `Click to edit ${label}`
              : undefined
            : String(value)
        }
        style={{
          ...inlineBuiltinCellStyle,
          gap: copyable ? "0.2rem" : inlineBuiltinCellStyle.gap,
          cursor: editOnDisplayClick
            ? inlineBuiltinCellStyle.cursor
            : "default",
        }}
      >
        <span
          style={{
            display: "block",
            flex: "1 1 auto",
            width: 0,
            minWidth: 0,
            maxWidth: disableTruncation ? "none" : "100%",
            overflow: disableTruncation ? "visible" : "hidden",
            textOverflow: disableTruncation ? "clip" : "ellipsis",
            whiteSpace: "nowrap",
            color: isEmpty ? "var(--accent-color)" : "inherit",
          }}
        >
          {isEmpty ? (
            <span style={inlineBuiltinEmptyStyle}>+ Add {label}</span>
          ) : renderValue ? (
            renderValue(value)
          ) : (
            String(value)
          )}
        </span>
        {afterEdit}
        {showEditButton && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (onEdit) onEdit(lead, field);
              else setEditing(true);
            }}
            aria-label={`Edit ${label} for ${lead.name || "lead"}`}
            title={`Edit ${label}`}
            style={{
              ...actionIconBtn,
              flexShrink: 0,
              padding: 2,
              opacity: hovered ? 0.85 : 0,
              pointerEvents: hovered ? "auto" : "none",
              transition: "opacity 0.15s ease",
            }}
          >
            <Pencil size={12} />
          </button>
        )}
        {copyable && (
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copied ? `${label} copied` : `Copy ${label}`}
            title={copied ? "Copied" : "Click to Copy"}
            style={{
              ...actionIconBtn,
              flexShrink: 0,
              padding: 2,
              opacity: hovered ? 0.85 : 0,
              pointerEvents: hovered ? "auto" : "none",
              transition: "opacity 0.15s ease",
              color: copied ? "var(--success-color)" : "var(--text-secondary)",
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        )}
      </span>
    );
  }

  if (type === "select") {
    return (
      <select
        ref={inputRef}
        className="input-field"
        value={draft}
        disabled={saving}
        onChange={(e) => save(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(false);
        }}
        aria-label={`Edit ${label} for ${lead.name || "lead"}`}
        style={{
          width: "100%",
          minWidth: 120,
          padding: "0.35rem 0.45rem",
          fontSize: "0.8125rem",
        }}
      >
        <option value="">Select</option>
        {retainCurrentOption && value && !options.some((option) => (option.value || option) === value) && (
          <option value={value} disabled>{value} (current)</option>
        )}
        {options.map((opt) => (
          <option key={opt.value || opt} value={opt.value || opt}>
            {opt.label || opt}
          </option>
        ))}
      </select>
    );
  }

  return (
    <>
    <input
      ref={inputRef}
      className="input-field"
      type={type}
      value={draft}
      disabled={saving}
      onChange={(e) => {
        setDraft(e.target.value);
        setValidationError(validateValue?.(e.target.value) || "");
        lastRejectedNameRef.current = null;
      }}
      onBlur={() => save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          if (validateValue) {
            setDraft(value ?? "");
            setValidationError("");
          }
          setEditing(false);
        }
      }}
      aria-label={`Edit ${label} for ${lead.name || "lead"}`}
      aria-invalid={validationError ? true : undefined}
      aria-describedby={validationError ? `lead-${field}-error-${lead.id}` : undefined}
      inputMode={field === "phone" ? validateValue ? "tel" : "numeric" : undefined}
      pattern={field === "phone" && !validateValue ? "[0-9]*" : undefined}
      maxLength={field === "phone" && !validateValue ? 15 : undefined}
      style={{
        width: "100%",
        minWidth: 120,
        padding: "0.35rem 0.45rem",
        fontSize: "0.8125rem",
      }}
    />
    {validationError && <span id={`lead-${field}-error-${lead.id}`} role="alert" style={{ display: "block", marginTop: 4, color: "var(--danger-color, #b42318)", fontSize: 12 }}>{validationError}</span>}
    </>
  );
}

function CreateLeadFieldsPicker({
  fields,
  visibleKeys,
  requiredKeys,
  onClose,
  onSave,
}) {
  const [query, setQuery] = useState("");
  const [draftVisible, setDraftVisible] = useState(() => new Set(visibleKeys));
  const [draftRequired, setDraftRequired] = useState(
    () => new Set(requiredKeys),
  );
  const normalizedQuery = query.trim().toLowerCase();
  const filteredFields = fields.filter(
    (field) =>
      !normalizedQuery || field.label.toLowerCase().includes(normalizedQuery),
  );
  const hasSelectedOptionalFields = fields.some(
    (field) => !field.lockedVisible && draftVisible.has(field.key),
  );
  const selectedFieldCount = fields.filter(
    (field) => field.lockedVisible || draftVisible.has(field.key),
  ).length;

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const toggleField = (field) => {
    if (field.lockedVisible) return;
    setDraftVisible((current) => {
      const next = new Set(current);
      if (next.has(field.key)) {
        next.delete(field.key);
        setDraftRequired((required) => {
          const nextRequired = new Set(required);
          nextRequired.delete(field.key);
          return nextRequired;
        });
      } else next.add(field.key);
      return next;
    });
  };

  const toggleRequired = (field) => {
    if (field.lockedRequired || !draftVisible.has(field.key)) return;
    setDraftRequired((current) => {
      const next = new Set(current);
      if (next.has(field.key)) next.delete(field.key);
      else next.add(field.key);
      return next;
    });
  };

  return createPortal(
    <div
      className="create-lead-fields-picker-backdrop--generic"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1250,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1rem",
        background: "rgba(15, 23, 42, 0.48)",
      }}
    >
      <div
        className="create-lead-fields-picker--generic"
        role="dialog"
        aria-modal="true"
        aria-label="Customize Create Lead fields"
        onMouseDown={(event) => event.stopPropagation()}
        style={{
          width: "min(560px, calc(100vw - 2rem))",
          maxHeight: "min(680px, calc(100vh - 2rem))",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          borderRadius: 14,
          background: "var(--modal-bg, var(--bg-color, #fff))",
          color: "var(--text-primary)",
          boxShadow: "0 24px 64px rgba(15, 23, 42, 0.28)",
        }}
      >
        <div
          className="create-lead-fields-picker__header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "1rem",
            padding: "1rem 1.1rem",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: "1rem" }}>Customize fields</h3>
            <p
              style={{
                margin: "0.25rem 0 0",
                color: "var(--text-secondary)",
                fontSize: "0.78rem",
              }}
            >
              Choose the fields shown when you create a lead.
            </p>
            <div style={{ display: "flex", gap: "0.45rem", marginTop: "0.55rem", flexWrap: "wrap" }}>
              <strong style={{ padding: "0.35rem 0.6rem", borderRadius: 999, background: "color-mix(in srgb, var(--primary-color, var(--accent-color)) 8%, transparent)", color: "var(--primary-color, var(--accent-color))", fontSize: "0.72rem", lineHeight: 1, whiteSpace: "nowrap" }}>Total fields: {fields.length}</strong>
              <strong style={{ padding: "0.35rem 0.6rem", borderRadius: 999, background: "#ecfdf5", color: "#047857", fontSize: "0.72rem", lineHeight: 1, whiteSpace: "nowrap" }}>Selected fields: {selectedFieldCount}</strong>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close field customization"
            onClick={onClose}
            style={{
              display: "inline-flex",
              border: 0,
              padding: 4,
              background: "transparent",
              color: "var(--text-secondary)",
              cursor: "pointer",
            }}
          >
            <X size={18} />
          </button>
        </div>
        <div className="create-lead-fields-picker__search" style={{ position: "relative", margin: "0.85rem 1.1rem 0" }}>
          <Search
            size={15}
            aria-hidden="true"
            style={{
              position: "absolute",
              left: "0.7rem",
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--text-secondary)",
            }}
          />
          <input
            className="input-field"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search fields"
            aria-label="Search Create Lead fields"
            autoFocus
            style={{ width: "100%", paddingLeft: "2.1rem" }}
          />
        </div>
        <div
          className="create-lead-fields-picker__list"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "0.75rem 1.1rem 1rem",
          }}
        >
          {filteredFields.map((field) => {
            const checked = field.lockedVisible || draftVisible.has(field.key);
            const required =
              field.lockedRequired || draftRequired.has(field.key);
            return (
              <div
                key={field.key}
                className="create-lead-fields-picker__row"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.65rem",
                  padding: "0.55rem 0.25rem",
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.65rem",
                    flex: 1,
                    minWidth: 0,
                    cursor: field.lockedVisible ? "default" : "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={field.lockedVisible}
                    aria-label={field.label}
                    onChange={() => toggleField(field)}
                  />
                  <span style={{ minWidth: 0 }}>{field.label}</span>
                </label>
                <label
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.35rem",
                    color: "var(--text-secondary)",
                    fontSize: "0.72rem",
                    cursor:
                      field.lockedRequired || !checked ? "default" : "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={required}
                    disabled={field.lockedRequired || !checked}
                    aria-label={`Require ${field.label}`}
                    onChange={() => toggleRequired(field)}
                  />
                  Required
                </label>
              </div>
            );
          })}
          {filteredFields.length === 0 && (
            <p style={{ color: "var(--text-secondary)", fontSize: "0.85rem" }}>
              No matching fields.
            </p>
          )}
        </div>
        <div
          className="create-lead-fields-picker__footer"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            padding: "0.8rem 1.1rem",
            borderTop: "1px solid var(--border-color)",
          }}
        >
          <div
            className="create-lead-fields-picker__bulk-actions"
            style={{
              display: "flex",
              flexWrap: "nowrap",
              gap: "0.4rem",
            }}
          >
            {hasSelectedOptionalFields && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() =>
                  setDraftVisible(
                    new Set(
                      fields
                        .filter((field) => field.lockedVisible)
                        .map((field) => field.key),
                    ),
                  )
                }
              >
                Deselect selected fields
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={() =>
                setDraftVisible(new Set(fields.map((field) => field.key)))
              }
            >
              Select all fields
            </button>
          </div>
          <div
            className="create-lead-fields-picker__submit-actions"
            style={{
              display: "flex",
              flexWrap: "nowrap",
              gap: "0.5rem",
            }}
          >
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                onSave({
                  visible: fields
                    .filter(
                      (field) =>
                        field.lockedVisible || draftVisible.has(field.key),
                    )
                    .map((field) => field.key),
                  required: fields
                    .filter(
                      (field) =>
                        (field.lockedVisible || draftVisible.has(field.key)) &&
                        (field.lockedRequired || draftRequired.has(field.key)),
                    )
                    .map((field) => field.key),
                })
              }
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function normalizeLeadFieldIdentity(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
}

function LeadFieldCreateModal({ onClose, onCreated, notify, existingFields = [], reservedFields = [] }) {
  const [label, setLabel] = useState("");
  const [fieldType, setFieldType] = useState("text");
  const [optionsText, setOptionsText] = useState("");
  const [tooltip, setTooltip] = useState("");
  const [placeholder, setPlaceholder] = useState("");
  const [isRequired, setIsRequired] = useState(false);
  const [saving, setSaving] = useState(false);
  const [labelError, setLabelError] = useState("");

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose, saving]);

  const validateLabel = () => {
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setLabelError("Label is required.");
      return false;
    }
    const candidate = normalizeLeadFieldIdentity(trimmedLabel);
    const duplicateExists = [...existingFields, ...reservedFields].some((field) => (
      [field?.fieldKey, field?.key, field?.value, field?.id, field?.label]
        .map(normalizeLeadFieldIdentity)
        .filter(Boolean)
        .includes(candidate)
    ));
    setLabelError(duplicateExists ? "A field with this name already exists." : "");
    return !duplicateExists;
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    const trimmedLabel = label.trim();
    if (!validateLabel()) return;

    const options = optionsText
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean);
    if (
      LEAD_CUSTOM_FIELD_TYPES_WITH_OPTIONS.has(fieldType) &&
      !options.length
    ) {
      notify.error("Enter at least one option, separated by commas");
      return;
    }

    setSaving(true);
    try {
      const body = {
        label: trimmedLabel,
        fieldType,
        isRequired,
      };
      if (LEAD_CUSTOM_FIELD_TYPES_WITH_OPTIONS.has(fieldType)) {
        body.options = options;
      }
      if (tooltip.trim()) body.tooltip = tooltip.trim();
      if (placeholder.trim()) body.placeholder = placeholder.trim();

      const created = await fetchApi("/api/lead-custom-fields", {
        method: "POST",
        body: JSON.stringify(body),
        silent: true,
      });
      notify.success("Field created");
      onCreated(created);
    } catch (err) {
      if (["DUPLICATE_FIELD_KEY", "RESERVED_FIELD_KEY"].includes(err?.code)) {
        setLabelError("A field with this name already exists.");
      } else {
        notify.error(err?.message || "Failed to create field");
      }
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      role="presentation"
      className="lead-field-create-backdrop--generic"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1200,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1rem",
        overflow: "hidden",
        background: "rgba(15, 23, 42, 0.48)",
      }}
    >
      <div
        role="dialog"
        className="lead-field-create-dialog--generic"
        aria-modal="true"
        aria-labelledby="lead-field-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
        style={{
          width: "min(560px, calc(100vw - 2rem))",
          minWidth: 0,
          boxSizing: "border-box",
          maxHeight: "min(720px, calc(100vh - 2rem))",
          overflowY: "auto",
          overflowX: "hidden",
          padding: "1.5rem",
          borderRadius: 14,
          background: "var(--modal-bg, var(--surface-color, #ffffff))",
          color: "var(--text-primary)",
          boxShadow: "0 24px 64px rgba(15, 23, 42, 0.28)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "1rem",
            minWidth: 0,
            marginBottom: "1.25rem",
          }}
        >
          <div style={{ minWidth: 0 }}>
            <h2
              id="lead-field-modal-title"
              style={{ margin: 0, fontSize: "1.15rem" }}
            >
              Add Lead Field
            </h2>
            <p
              style={{
                margin: "0.35rem 0 0",
                color: "var(--text-secondary)",
                fontSize: "0.85rem",
              }}
            >
              Add a field for this organization&rsquo;s leads.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close Add Lead Field"
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 6,
              border: "1px solid var(--border-color)",
              borderRadius: 7,
              background: "var(--surface-color)",
              color: "var(--text-secondary)",
              cursor: saving ? "not-allowed" : "pointer",
            }}
          >
            <X size={17} />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "1rem",
            minWidth: 0,
          }}
        >
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "0.4rem",
              minWidth: 0,
              fontSize: "0.85rem",
              fontWeight: 600,
            }}
          >
            Label
            <input
              id="lead-field-modal-label"
              type="text"
              className="input-field"
              value={label}
              onChange={(event) => { setLabel(event.target.value); if (labelError) setLabelError(""); }}
              onBlur={validateLabel}
              placeholder="e.g. Referral Source"
              maxLength={80}
              autoFocus
              aria-invalid={Boolean(labelError)}
              style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}
            />
            {labelError ? (
              <span role="alert" style={{ color: "var(--danger-color, #ef4444)", fontSize: "0.75rem", fontWeight: 400 }}>
                {labelError}
              </span>
            ) : null}
          </label>

          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "0.4rem",
              minWidth: 0,
              fontSize: "0.85rem",
              fontWeight: 600,
            }}
          >
            Field Type
            <select
              className="input-field"
              value={fieldType}
              onChange={(event) => setFieldType(event.target.value)}
              style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}
            >
              {LEAD_CUSTOM_FIELD_TYPE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          {LEAD_CUSTOM_FIELD_TYPES_WITH_OPTIONS.has(fieldType) && (
            <label
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.4rem",
                minWidth: 0,
                fontSize: "0.85rem",
                fontWeight: 600,
              }}
            >
              Options
              <span
                style={{
                  color: "var(--text-secondary)",
                  fontSize: "0.78rem",
                  fontWeight: 400,
                }}
              >
                Comma-separated, for example: Google, Referral, Event
              </span>
              <input
                type="text"
                className="input-field"
                value={optionsText}
                onChange={(event) => setOptionsText(event.target.value)}
                placeholder="Google, Referral, Event"
                style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}
              />
            </label>
          )}

          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "0.4rem",
              minWidth: 0,
              fontSize: "0.85rem",
              fontWeight: 600,
            }}
          >
            Tooltip
            <span
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.78rem",
                fontWeight: 400,
              }}
            >
              Optional explanation shown near the field.
            </span>
            <input
              type="text"
              className="input-field"
              value={tooltip}
              onChange={(event) => setTooltip(event.target.value)}
              placeholder="e.g. Where did this lead hear about us?"
              maxLength={255}
              style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}
            />
          </label>

          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "0.4rem",
              minWidth: 0,
              fontSize: "0.85rem",
              fontWeight: 600,
            }}
          >
            Placeholder
            <span
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.78rem",
                fontWeight: 400,
              }}
            >
              Optional hint shown inside the field.
            </span>
            <input
              type="text"
              className="input-field"
              value={placeholder}
              onChange={(event) => setPlaceholder(event.target.value)}
              placeholder="e.g. Enter referral source"
              maxLength={255}
              style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}
            />
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              fontSize: "0.85rem",
            }}
          >
            <input
              type="checkbox"
              checked={isRequired}
              onChange={(event) => setIsRequired(event.target.checked)}
            />
            Required
          </label>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "0.6rem",
              flexWrap: "wrap",
              minWidth: 0,
              marginTop: "0.25rem",
            }}
          >
            <button
              type="button"
              className="btn-secondary"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save Field"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

const Leads = ({ initialListState = null } = {}) => {
  const location = useLocation();
  const navigate = useNavigate();
  const notify = useNotify();
  // #600  vertical-aware Lead form. Wellness tenants get the Patient-intake
  // field set (Phone required, wellness sources, treatment of interest,
  // preferred location/practitioner); generic CRM keeps the original fields.
  const auth = useContext(AuthContext);
  const isWellness = auth?.tenant?.vertical === "wellness";
  const isTravel = auth?.tenant?.vertical === "travel";
  const isPhoneViewport = useMediaQuery("(max-width: 768px)");
  const { activeSubBrand } = useActiveSubBrand();
  // Callified AI calling is only available in the generic CRM vertical.
  const isGeneric = !isWellness && !isTravel;
  const genericLeadStatuses = useGenericLeadStatuses(isGeneric);
  const includesAllCrmStatuses = isGeneric || isWellness;
  const usesSplitLeadTableLayout = isGeneric || isTravel || isWellness;
  const [drillParams, setDrillParams] = useSearchParams();
  const focusedCallifiedLeadId = isGeneric
    ? Number(drillParams.get("callifiedLeadId"))
    : 0;
  const focusedLeadSearch = isGeneric
    ? String(drillParams.get("leadSearch") || "").trim()
    : "";
  const leadsPaginationStorageKey = `${LEADS_PAGINATION_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  const queryLeadsTableState = readLeadsTableStateFromQuery(location.search, {
    includeMedium: isGeneric,
  });
  const hasInitialQueryFilters = Boolean(queryLeadsTableState?.advancedFilters?.length);
  const initialQueryFiltersJson = JSON.stringify(queryLeadsTableState?.advancedFilters || []);
  const restoredLeadsTableState = (() => {
    try {
      return queryLeadsTableState
        || location.state?.leadsTableState
        || JSON.parse(window.sessionStorage.getItem(leadsPaginationStorageKey) || "null")?.tableState
        || {};
    } catch {
      return queryLeadsTableState || location.state?.leadsTableState || {};
    }
  })();
  const [leadTableDensity, setLeadTableDensity] = useState(() => {
    if (restoredLeadsTableState.leadTableDensity) return restoredLeadsTableState.leadTableDensity;
    if (!isGeneric || typeof window === "undefined") return "comfortable";
    try {
      return window.localStorage.getItem(LEADS_TABLE_DENSITY_STORAGE_KEY) ===
        "compact"
        ? "compact"
        : "comfortable";
    } catch {
      return "comfortable";
    }
  });
  // Generic and Travel share tenant-scoped lead custom fields and column
  // preferences. Wellness keeps its separate patient field surfaces.
  const supportsLeadCustomFields = isGeneric || isTravel;
  const supportsColumnCustomization = isGeneric || isTravel;
  // Generic, Travel, and Wellness keep horizontal movement at the bottom of the records.
  const showLeadsTopScrollbar = !usesSplitLeadTableLayout;
  // Assignment/deletion UI is driven by the effective Leads grants. Travel
  // non-admins can still use the separate owner-scoped assignment flow below.
  const isAdmin = auth?.user?.role === "ADMIN";
  const { hasPermission, isReady: permissionsReady } = usePermissions();
  // Leads is normally mounted behind the route-level RoleGuard. Keep the
  // standalone component usable for the existing unauthenticated test/demo
  // render, while authenticated sessions remain fully permission-driven.
  const hasLegacyRenderAccess = !auth?.user;
  const canLeadRead =
    hasLegacyRenderAccess ||
    (permissionsReady && hasPermission("leads", "read"));
  const canLeadWrite =
    hasLegacyRenderAccess ||
    (permissionsReady && hasPermission("leads", "write"));
  const canLeadExport =
    hasLegacyRenderAccess ||
    (permissionsReady &&
      (hasPermission("leads", "export") ||
        hasPermission("contacts", "export")));
  const canLeadUpdate =
    hasLegacyRenderAccess ||
    (permissionsReady && hasPermission("leads", "update"));
  const canAssignLead =
    hasLegacyRenderAccess ||
    (permissionsReady &&
      (hasPermission("leads", "update") ||
        hasPermission("contacts", "update")));
  const canLeadDelete =
    hasLegacyRenderAccess ||
    (permissionsReady && hasPermission("leads", "delete"));
  const canLeadBulkActions = canLeadUpdate || canLeadDelete;
  // Tenant-wide Callified settings follow the effective settings.manage grant.
  // Lead campaign data is separate and follows the effective leads grants.
  const canManageCallSettings =
    hasLegacyRenderAccess ||
    (permissionsReady && hasPermission("settings", "manage"));
  const [leads, setLeads] = useState([]);
  const [duplicateOnly, setDuplicateOnly] = useState(false);
  const [genericLifecycleOptions, setGenericLifecycleOptions] = useState([]);
  useEffect(() => {
    if (!isGeneric) return undefined;
    let active = true;
    fetchApi("/api/tenant-settings/generic.contactLifecycleStages", {
      silent: true,
    })
      .then((setting) => {
        if (!active) return;
        try {
          const stages = JSON.parse(setting?.value || "[]");
          setGenericLifecycleOptions(
            (Array.isArray(stages) ? stages : [])
              .flatMap((stage) =>
                Array.isArray(stage?.options)
                  ? stage.options.map((option, optionIndex) => ({
                      id: String(option.id || ""),
                      label: String(option.label || ""),
                      status: option.status,
                      negative: optionIndex > 0 || option.negative === true,
                    }))
                  : [],
              )
              .filter((option) => option.id && option.label && option.status),
          );
        } catch (_error) {
          setGenericLifecycleOptions([]);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isGeneric]);
  const [pickupPlotStatusByContact, setPickupPlotStatusByContact] = useState(
    () => new Map(),
  );
  const [pickupLocationOptions, setPickupLocationOptions] = useState([]);
  const [plotAssignmentInventory, setPlotAssignmentInventory] = useState({
    plots: [],
    allPlots: [],
    customers: [],
  });
  const [assigningPlotLead, setAssigningPlotLead] = useState(null);
  const [assigningPlotName, setAssigningPlotName] = useState("");
  const [assigningPlotIds, setAssigningPlotIds] = useState([]);
  const [assigningPlots, setAssigningPlots] = useState(false);
  const [viewingLeadPlots, setViewingLeadPlots] = useState(null);
  const [changingPlotAssignment, setChangingPlotAssignment] = useState(null);
  const [editingLeadPlotName, setEditingLeadPlotName] = useState("");
  const [originalEditingLeadPlotName, setOriginalEditingLeadPlotName] =
    useState("");
  const [leadReplacementPlotIds, setLeadReplacementPlotIds] = useState([]);
  const [changingPlotNumber, setChangingPlotNumber] = useState(false);
  const loadPlotAssignmentInventory = useCallback(async () => {
    if (!isGeneric || !isAdmin) {
      setPlotAssignmentInventory({ plots: [], allPlots: [], customers: [] });
      return { plots: [], allPlots: [], customers: [] };
    }
    try {
      // Use the same projection as Customer Workflow so both entry points
      // share identical plot availability and assignment semantics.
      const response = await fetchApi(
        "/api/pickup-plot-inventory/customer-pickups",
        { silent: true },
      );
      const next = {
        plots: Array.isArray(response?.plots) ? response.plots : [],
        allPlots: Array.isArray(response?.allPlots)
          ? response.allPlots
          : Array.isArray(response?.plots)
            ? response.plots
            : [],
        customers: [
          ...(Array.isArray(response?.customers) ? response.customers : []),
          ...(Array.isArray(response?.plotAssignments)
            ? response.plotAssignments
            : []),
        ],
      };
      setPlotAssignmentInventory(next);
      return next;
    } catch (_error) {
      setPlotAssignmentInventory({ plots: [], allPlots: [], customers: [] });
      return { plots: [], allPlots: [], customers: [] };
    }
  }, [isAdmin, isGeneric]);
  useEffect(() => {
    void loadPlotAssignmentInventory();
  }, [loadPlotAssignmentInventory]);
  const [genericActionsToolbarHost, setGenericActionsToolbarHost] =
    useState(null);
  const [travelActionsToolbarHost, setTravelActionsToolbarHost] = useState(null);
  const [mobileLeadActionsOpen, setMobileLeadActionsOpen] = useState(false);
  const [genericTransferHost, setGenericTransferHost] = useState(null);
  const [leadTagCatalog, setLeadTagCatalog] = useState([]);
  const [leadTagColors, setLeadTagColors] = useState({});
  const [staff, setStaff] = useState([]);
  const staffRequestId = useRef(0);
  const [services, setServices] = useState([]);
  const [locations, setLocations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState(restoredLeadsTableState.searchTerm ?? focusedLeadSearch);
  const leadRequestSequenceRef = useRef(0);
  const genericPhoneCountryUserChangedRef = useRef(false);
  const genericPhoneCountryDetectionRunRef = useRef(false);
  const fetchLeadsRef = useRef(null);
  const refreshLeadsRef = useRef(null);
  const refreshInFlight = useRef(null);
  const refreshCallifiedStatusRef = useRef(null);
  const callifiedStatusRefreshInFlight = useRef(null);
  const classifyVisibleLeadsRef = useRef(null);
  const storedLeadsListState = readLeadsPaginationState(
    leadsPaginationStorageKey,
  );
  const routeLeadsListState = location.state?.leadsListState;
  // The URL is the canonical page location. A detail route keeps the list
  // page in its query string, while router state and session storage are only
  // fallbacks for older/direct links. Prefer the URL so stale state from a
  // previous profile cannot put the embedded Leads backdrop on page one.
  const queryLeadsListState = readLeadsPaginationStateFromQuery(
    location.search,
  );
  const restoredLeadsListState =
    initialListState ||
    queryLeadsListState ||
    routeLeadsListState ||
    storedLeadsListState;
  const restoredPageIndex = Number(restoredLeadsListState?.pageIndex);
  const restoredPageSize = Number(restoredLeadsListState?.pageSize);
  const initialLeadsPage =
    Number.isInteger(restoredPageIndex) && restoredPageIndex >= 0
      ? restoredPageIndex
      : 0;
  const initialPageSize =
    Number.isInteger(restoredPageSize) &&
    restoredPageSize >= 1 &&
    restoredPageSize <= MAX_LEADS_PAGE_SIZE
      ? restoredPageSize
      : 10;
  const [leadsPage, setLeadsPage] = useState(initialLeadsPage);
  const [leadsPageSize, setLeadsPageSize] = useState(initialPageSize);
  // Generic CRM uses API pagination; other verticals keep their existing
  // client-side pagination behavior.
  const [genericLeadsPageSize, setGenericLeadsPageSize] = useState(
    isGeneric ? initialPageSize : GENERIC_LEADS_PAGE_SIZE,
  );
  const [customLeadsPageSizeOpen, setCustomLeadsPageSizeOpen] = useState(false);
  const leadsPageSizeSelectRef = useRef(null);
  const [customLeadsPageSizeDraft, setCustomLeadsPageSizeDraft] = useState("");
  const [customLeadsPageSizeError, setCustomLeadsPageSizeError] = useState("");
  const [leadPagination, setLeadPagination] = useState({
    total: 0,
    leadTotal: 0,
    totalPages: 1,
    page: 1,
    limit: genericLeadsPageSize,
  });
  const genericPageEffectInitializedRef = useRef(false);
  const genericQueryEffectInitializedRef = useRef(false);
  const [pageInput, setPageInput] = useState(String(initialLeadsPage + 1));
  const [scheduleSelection, setScheduleSelection] = useState(null);
  const [selectedLeads, setSelectedLeads] = useState([]);
  const [groupSelectionLead, setGroupSelectionLead] = useState(null);
  const [groupDeleteLead, setGroupDeleteLead] = useState(null);
  const [duplicateActionBusy, setDuplicateActionBusy] = useState(false);
  const [duplicateGroups, setDuplicateGroups] = useState(null);
  const [manualSelectionGroups, setManualSelectionGroups] = useState(() => new Set());
  const [expandedEmailGroups, setExpandedEmailGroups] = useState(() => new Set());
  const [seenEmailGroups, setSeenEmailGroups] = useState(() => {
    try { return JSON.parse(localStorage.getItem('generic-lead-seen-email-groups') || '{}'); }
    catch { return {}; }
  });
  const showGenericSelectionActions = isGeneric && selectedLeads.length > 0 && canLeadBulkActions;
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const dragCheckboxProps = useLeadCheckboxDrag(setSelectedLeads, isGeneric);
  const selectedLeadIds = useMemo(() => new Set(selectedLeads), [selectedLeads]);

  // Keep router pagination authoritative when the list is remounted after a
  // detail view. This also repairs a transient page-one state if another
  // mount effect runs before the first page-2 request completes.
  useEffect(() => {
    if ((!isGeneric && !isTravel) || location.pathname !== "/leads") return;
    const queryState = readLeadsPaginationStateFromQuery(location.search);
    if (!queryState) return;
    setLeadsPage((current) => (
      current === queryState.pageIndex ? current : queryState.pageIndex
    ));
    const setPageSize = isGeneric
      ? setGenericLeadsPageSize
      : setLeadsPageSize;
    setPageSize((current) => (
      current === queryState.pageSize ? current : queryState.pageSize
    ));
  }, [isGeneric, isTravel, location.pathname, location.search]);

  // Keep the current Generic Leads page available even when the detail route
  // is opened without React Router location state (for example from a stale
  // browser history entry or a direct profile link). The URL is the primary
  // source on the list route; session storage is the same-tab fallback used by
  // the Leads backdrop rendered inside ContactDetail.
  useEffect(() => {
    if (!isGeneric && !isTravel) return;
    const pageIndex = Math.max(0, leadsPage);
    const pageSize = Math.min(
      MAX_LEADS_PAGE_SIZE,
      Math.max(1, isGeneric ? genericLeadsPageSize : leadsPageSize),
    );
    try {
      const stored = JSON.parse(
        window.sessionStorage.getItem(leadsPaginationStorageKey) || "null",
      );
      const storedReturnTo = typeof stored?.returnTo === "string"
        && stored.returnTo.startsWith("/")
        && !stored.returnTo.startsWith("//")
        ? stored.returnTo
        : null;
      const returnTo = location.pathname === "/leads"
        ? buildLeadsListPath(location.search, pageIndex, pageSize)
        : storedReturnTo;
      window.sessionStorage.setItem(
        leadsPaginationStorageKey,
        JSON.stringify({
          pageIndex,
          pageSize,
          ...(returnTo ? { returnTo } : {}),
          ...(stored?.tableState ? { tableState: stored.tableState } : {}),
        }),
      );
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }, [
    genericLeadsPageSize,
    isGeneric,
    isTravel,
    leadsPage,
    leadsPageSize,
    leadsPaginationStorageKey,
    location.pathname,
    location.search,
  ]);

  // Keep the restored list search current even when the user leaves via the
  // sidebar instead of opening a lead detail. An empty value must overwrite
  // the previous query, or the old search reappears on the next visit.
  useEffect(() => {
    if (!isGeneric || location.pathname !== "/leads") return;
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(leadsPaginationStorageKey) || "null") || {};
      window.sessionStorage.setItem(leadsPaginationStorageKey, JSON.stringify({
        ...stored,
        tableState: { ...(stored.tableState || {}), searchTerm },
      }));
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }, [isGeneric, leadsPaginationStorageKey, location.pathname, searchTerm]);

  useEffect(() => {
    if (!isGeneric || typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        LEADS_TABLE_DENSITY_STORAGE_KEY,
        leadTableDensity,
      );
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }, [isGeneric, leadTableDensity]);
  const columnLayoutStorageKey = isWellness
    ? `${LEADS_COLUMN_LAYOUT_STORAGE_KEY}.wellness.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`
    : LEADS_COLUMN_LAYOUT_STORAGE_KEY;
  const [columnLayoutStorageOwnerKey, setColumnLayoutStorageOwnerKey] =
    useState(columnLayoutStorageKey);
  const [columnLayout, setColumnLayout] = useState(() =>
    readLeadsColumnLayout(columnLayoutStorageKey),
  );
  useEffect(() => {
    if (columnLayoutStorageOwnerKey === columnLayoutStorageKey) return;
    setColumnLayout(readLeadsColumnLayout(columnLayoutStorageKey));
    setColumnLayoutStorageOwnerKey(columnLayoutStorageKey);
  }, [columnLayoutStorageKey, columnLayoutStorageOwnerKey]);
  const resizeStateRef = useRef(null);
  const leadsFrozenTableRef = useRef(null);
  const leadsScrollableTableRef = useRef(null);
  const leadsHorizontalTouchRef = useRef(null);
  const [bulkAgent, setBulkAgent] = useState("");
  const [bulkCampaignId, setBulkCampaignId] = useState("");
  const [bulkCampaignSaving, setBulkCampaignSaving] = useState(false);
  const [leadBulkActionsOpen, setLeadBulkActionsOpen] = useState(false);
  const [mobileBulkMenuRect, setMobileBulkMenuRect] = useState(null);

  useLayoutEffect(() => {
    if (!leadBulkActionsOpen || !isTravel || !isPhoneViewport) {
      setMobileBulkMenuRect(null);
      return undefined;
    }
    const updateMobileBulkMenuRect = () => {
      const frame = document.querySelector(".travel-content-frame");
      const rect = frame?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      setMobileBulkMenuRect({
        left: Math.round(rect.left + 8),
        top: Math.round(rect.top + 8),
        width: Math.max(0, Math.round(rect.width - 16)),
        maxHeight: Math.max(0, Math.round(rect.height - 16)),
      });
    };
    updateMobileBulkMenuRect();
    window.addEventListener("resize", updateMobileBulkMenuRect);
    window.addEventListener("scroll", updateMobileBulkMenuRect, true);
    return () => {
      window.removeEventListener("resize", updateMobileBulkMenuRect);
      window.removeEventListener("scroll", updateMobileBulkMenuRect, true);
    };
  }, [isPhoneViewport, isTravel, leadBulkActionsOpen]);

  useEffect(() => {
    if (!leadBulkActionsOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      const target = event.target;
      if (target.closest?.('.lead-bulk-actions-control')) return;
      if (target.closest?.('input[type="checkbox"]')) return;
      setLeadBulkActionsOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [leadBulkActionsOpen]);
  // Wellness Callified calling — the AI / Manual chooser used by Appointments
  // and Patients. Distinct from the generic-vertical flow below, which has its
  // own dialog, auto-campaign rules and lead-status sync; the hook returns
  // disabled on every non-wellness tenant so the two never both appear.
  const wellnessCall = useLeadCalling();

  // Callified AI calling state
  const [callifiedCallLead, setCallifiedCallLead] = useState(null);
  const [callifiedDetailsLead, setCallifiedDetailsLead] = useState(null);
  const [callifiedConfigured, setCallifiedConfigured] = useState(null); // null = loading
  const [callifiedCampaigns, setCallifiedCampaigns] = useState([]);
  const [callifiedSummaries, setCallifiedSummaries] = useState({});
  const dialCampaignSelectionStorageKey = `${LEADS_DIAL_CAMPAIGNS_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.id || auth?.user?.userId || "user"}`;
  const [selectedCampaignIds, setSelectedCampaignIds] = useState(() => {
    try {
      const saved = window.localStorage.getItem(
        dialCampaignSelectionStorageKey,
      );
      const parsed = saved ? JSON.parse(saved) : [];
      return Array.isArray(parsed)
        ? [...new Set(parsed.map(String).filter(Boolean))]
        : [];
    } catch (_err) {
      return [];
    }
  });
  // Generic CRM Leads page — auto-campaign assignment rules (replaces the
  // single auto-campaign dropdown). Toolbar dropdown shows a rule grid.
  const [autoCampaignRulesOpen, setAutoCampaignRulesOpen] = useState(false);
  const [autoCampaignRulesEnabled, setAutoCampaignRulesEnabled] =
    useState(false);
  const [autoCampaignRules, setAutoCampaignRules] = useState([]);
  const [savedCampaignPayload, setSavedCampaignPayload] = useState(null);
  const [campaignSaveError, setCampaignSaveError] = useState(null);
  const campaignEditRevision = useRef(0);
  const campaignEditsPending = useRef(false);
  const [autoCampaignRulesLoading, setAutoCampaignRulesLoading] =
    useState(false);
  const [autoCampaignRulesSaving, setAutoCampaignRulesSaving] = useState(false);
  const activeAutoCampaignRuleCount = autoCampaignRules.filter(
    (rule) =>
      rule.enabled &&
      rule.column &&
      String(rule.value || "").trim() &&
      Number(rule.campaignId) > 0,
  ).length;
  const autoCampaignAssignmentActive =
    autoCampaignRulesEnabled && activeAutoCampaignRuleCount > 0;

  useEffect(() => {
    try {
      if (selectedCampaignIds.length === 0) {
        window.localStorage.removeItem(dialCampaignSelectionStorageKey);
      } else {
        window.localStorage.setItem(
          dialCampaignSelectionStorageKey,
          JSON.stringify(selectedCampaignIds),
        );
      }
    } catch (_err) {
      // Browser storage is an enhancement; campaign selection still works
      // for the current session when storage is unavailable.
    }
  }, [dialCampaignSelectionStorageKey, selectedCampaignIds]);
  // #892  Create Lead surface is a header CTA + drawer (not the inline
  // always-visible form). `creating` drives whether the drawer is rendered.
  const [creating, setCreating] = useState(false);
  const [createLeadFieldsPickerOpen, setCreateLeadFieldsPickerOpen] =
    useState(false);
  const [leadFieldModalOpen, setLeadFieldModalOpen] = useState(false);
  const createLeadFieldsStorageKey = `${CREATE_LEAD_FIELDS_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  const createLeadDraftStorageKey = `${CREATE_LEAD_DRAFT_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  const [savedCreateLeadFieldPrefs, setSavedCreateLeadFieldPrefs] = useState(
    () =>
      isGeneric
        ? loadCreateLeadFieldPrefs(createLeadFieldsStorageKey)
        : { visible: null, required: null, quickAddSnapshot: null, requiredSnapshot: null },
  );
  const [leadDuplicate, setLeadDuplicate] = useState(null);
  const [creatingDuplicateLead, setCreatingDuplicateLead] = useState(false);
  const [nameStartsWith, setNameStartsWith] = useState(restoredLeadsTableState.nameStartsWith || "");
  const [sourceFilter, setSourceFilter] = useState(restoredLeadsTableState.sourceFilter || "");
  const [subBrandFilter, setSubBrandFilter] = useState(
    isTravel
      ? restoredLeadsTableState.subBrandFilter ?? activeSubBrand ?? ""
      : "",
  );
  const [stageFilter, setStageFilter] = useState(restoredLeadsTableState.stageFilter || "");

  useEffect(() => {
    setSavedCreateLeadFieldPrefs(
      isGeneric
        ? loadCreateLeadFieldPrefs(createLeadFieldsStorageKey)
        : { visible: null, required: null, quickAddSnapshot: null, requiredSnapshot: null },
    );
  }, [createLeadFieldsStorageKey, isGeneric]);

  useEffect(() => {
    if (drillParams.get("create") !== "1") return;
    setCreating(true);
    const next = new URLSearchParams(drillParams);
    next.delete("create");
    setDrillParams(next, { replace: true });
  }, [drillParams, setDrillParams]);

  useEffect(() => {
    if (isTravel) setSubBrandFilter(activeSubBrand || "");
  }, [activeSubBrand, isTravel]);
  const [previewLead, setPreviewLead] = useState(null);
  useEffect(() => {
    const applyLifecycleUpdate = (event) => {
      const update = event.detail;
      if (update?.id == null) return;
      const applyToLead = (lead) => {
        if (!lead || String(lead.id) !== String(update.id)) return lead;
        return {
          ...lead,
          status: update.status,
          lifecycleStageKey: update.lifecycleStageKey,
          ...(update.updatedAt ? { updatedAt: update.updatedAt } : {}),
        };
      };
      setLeads((current) => current.map(applyToLead));
      setPreviewLead(applyToLead);
    };

    window.addEventListener(
      CONTACT_LIFECYCLE_UPDATED_EVENT,
      applyLifecycleUpdate,
    );
    return () => window.removeEventListener(
      CONTACT_LIFECYCLE_UPDATED_EVENT,
      applyLifecycleUpdate,
    );
  }, []);
  useEffect(() => {
    const applyNoteUpdate = (event) => {
      const { contactId, activity } = event.detail || {};
      if (contactId == null || !activity?.id) return;
      const applyToLead = (lead) => {
        if (!lead || String(lead.id) !== String(contactId)) return lead;
        const activities = (lead.activities || []).filter((item) => String(item.id) !== String(activity.id));
        return { ...lead, activities: [activity, ...activities] };
      };
      setLeads((current) => current.map(applyToLead));
      setPreviewLead(applyToLead);
    };
    window.addEventListener(CONTACT_NOTE_UPDATED_EVENT, applyNoteUpdate);
    return () => window.removeEventListener(CONTACT_NOTE_UPDATED_EVENT, applyNoteUpdate);
  }, []);
  useEffect(() => {
    const applyTagsUpdate = (event) => {
      const { contactId, tags } = event.detail || {};
      if (contactId == null || tags == null) return;
      const applyToLead = (lead) => lead && String(lead.id) === String(contactId)
        ? { ...lead, tags }
        : lead;
      setLeads((current) => current.map(applyToLead));
      setPreviewLead(applyToLead);
    };
    window.addEventListener(CONTACT_TAGS_UPDATED_EVENT, applyTagsUpdate);
    return () => window.removeEventListener(CONTACT_TAGS_UPDATED_EVENT, applyTagsUpdate);
  }, []);
  const [tableNoteLead, setTableNoteLead] = useState(null);
  const [tableNoteSaving, setTableNoteSaving] = useState(false);
  const [tableNoteImageUploading, setTableNoteImageUploading] = useState(false);
  const tableNoteEditorRef = useRef(null);
  const tableNoteImageInputRef = useRef(null);
  const tableNoteSelectionRef = useRef(null);
  const [viewingPickupStatus, setViewingPickupStatus] = useState(null);
  const [savingPickupLocationId, setSavingPickupLocationId] = useState(null);
  // Generic CRM Callified filters
  const [campaignFilter, setCampaignFilter] = useState(restoredLeadsTableState.campaignFilter || "");
  const [leadStatusFilter, setLeadStatusFilter] = useState(restoredLeadsTableState.leadStatusFilter || "");
  const [assigneeFilter, setAssigneeFilter] = useState(restoredLeadsTableState.assigneeFilter || "");
  const [scoreMin, setScoreMin] = useState(restoredLeadsTableState.scoreMin || "");
  const [scoreMax, setScoreMax] = useState(restoredLeadsTableState.scoreMax || "");
  // Freshsales-style "Filter by" panel (components/FilterPanel.jsx) — a
  // dynamic field-picker + operator + checkbox-values panel that also
  // surfaces admin-defined Lead custom fields (Settings > Lead Fields),
  // separate from the fixed dropdowns above. Applied server-side via
  // ?filters=<JSON> (backend/routes/contacts.js FILTERABLE_FIELDS) so it
  // isn't bounded by the same ?limit=500 cap fetchLeads already applies.
  const leadFiltersStorageKey = `${LEADS_FILTERS_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  // Reusable filter templates persist in this browser, isolated per tenant and user.
  const leadFilterTemplatesStorageKey = `globuscrm.leads.filter-templates.v1.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  const webFormFromUrl = isGeneric
    ? String(drillParams.get("webForm") || "").trim()
    : "";
  const resettingDrawerFiltersRef = useRef(false);
  const [advancedFilters, setAdvancedFilters] = useState(() => {
    if (typeof window === "undefined") return [];
    if (Array.isArray(restoredLeadsTableState.advancedFilters)) return restoredLeadsTableState.advancedFilters;
    if (!supportsLeadCustomFields) return [];
    try {
      const saved = JSON.parse(
        window.sessionStorage.getItem(leadFiltersStorageKey) || "[]",
      );
      const restored = Array.isArray(saved)
        ? saved.filter(
            (filter) =>
              filter &&
              typeof filter.field === "string" &&
              typeof filter.operator === "string" &&
              Array.isArray(filter.values),
          )
        : [];
      return webFormFromUrl
        ? [
            ...restored.filter((filter) => filter?.field !== "webForm"),
            {
              field: "webForm",
              operator: "contains",
              values: [webFormFromUrl],
            },
          ]
        : restored;
    } catch (_err) {
      return webFormFromUrl
        ? [{ field: "webForm", operator: "contains", values: [webFormFromUrl] }]
        : [];
    }
  });

  // Dashboard drill-downs can mount this page before the initial filter state
  // has been hydrated. Reapply serialized URL filters so the drawer and the
  // first server request use the same state as a manual Filter by selection.
  useEffect(() => {
    if (!isGeneric || !supportsLeadCustomFields) return;
    if (resettingDrawerFiltersRef.current) return;
    const urlState = readLeadsTableStateFromQuery(location.search, {
      includeMedium: true,
    });
    if (!urlState?.advancedFilters?.length) return;
    setAdvancedFilters((current) =>
      JSON.stringify(current) === JSON.stringify(urlState.advancedFilters)
        ? current
        : urlState.advancedFilters,
    );
  }, [isGeneric, location.search, supportsLeadCustomFields]);

  useEffect(() => {
    if (!isGeneric) return;
    setAdvancedFilters((current) => {
      let changed = false;
      const next = current.map((filter) => {
        const label = filter?.field === "lifecycleStageKey"
          ? "Status"
          : filter?.field === "status"
            ? "CRM Status"
            : filter?.label;
        if (label === filter?.label) return filter;
        changed = true;
        return { ...filter, label };
      });
      return changed ? next : current;
    });
  }, [isGeneric]);

  useEffect(() => {
    if (!supportsLeadCustomFields) return;
    try {
      if (advancedFilters.length === 0) {
        window.sessionStorage.removeItem(leadFiltersStorageKey);
      } else {
        window.sessionStorage.setItem(
          leadFiltersStorageKey,
          JSON.stringify(advancedFilters),
        );
      }
    } catch (_err) {
      // Session storage is an enhancement; filters still work on this mount.
    }
  }, [advancedFilters, leadFiltersStorageKey, supportsLeadCustomFields]);
  // Sequential one-by-one call queue
  const [callQueue, setCallQueue] = useState([]);
  const [callQueueActive, setCallQueueActive] = useState(false);
  const [dialRunsVersion, setDialRunsVersion] = useState(0);
  const [bulkProgress, setBulkProgress] = useState(null);
  const bulkWorking = useRef(false);
  const [callStatusDrawerOpen, setCallStatusDrawerOpen] = useState(false);
  const [confirmDrawerStop, setConfirmDrawerStop] = useState(false);
  const [classifyingLeads, setClassifyingLeads] = useState(new Set());
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [automationSection, setAutomationSection] = useState("dialing");
  const [automationDirty, setAutomationDirty] = useState(false);
  const [automationSaveStatus, setAutomationSaveStatus] = useState('Changes save automatically.');
  const automationDirtyRef = useRef(false);
  const automationSaveRef = useRef(null);
  const [callSettingsSaving, setCallSettingsSaving] = useState(false);
  const closeAfterAutomationSaveRef = useRef(false);
  // Generic CRM Leads page — DNP retry settings (max retries + interval).
  const [dnpRetryEnabled, setDnpRetryEnabled] = useState(true);
  const [dnpMaxRetries, setDnpMaxRetries] = useState(3);
  const [dnpIntervalMinutes, setDnpIntervalMinutes] = useState(60);
  const [dnpRetryMode, setDnpRetryMode] = useState("delay");
  const [dnpDayInterval, setDnpDayInterval] = useState(1);
  const [dnpTimeLocal, setDnpTimeLocal] = useState("10:00");
  const [dnpSettingsLoading, setDnpSettingsLoading] = useState(false);
  const [pendingRetryEnabled, setPendingRetryEnabled] = useState(true);
  const [savedPendingRetryEnabled, setSavedPendingRetryEnabled] =
    useState(true);
  const [pendingMaxRetries, setPendingMaxRetries] = useState(3);
  const [pendingIntervalMinutes, setPendingIntervalMinutes] = useState(60);
  const [pendingRetryMode, setPendingRetryMode] = useState("delay");
  const [pendingDayInterval, setPendingDayInterval] = useState(1);
  const [pendingTimeLocal, setPendingTimeLocal] = useState("10:00");
  const retryTimezone = tenantTimezone(auth?.tenant) || "UTC";
  const [pendingSettingsLoading, setPendingSettingsLoading] = useState(false);
  // Generic CRM Leads page — auto-dial new leads toggle.
  const [autoDialNewLeadsEnabled, setAutoDialNewLeadsEnabled] = useState(true);
  // Generic CRM Leads page — background lead/call-status refresh toggle.
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState(true);
  const [savedAutoRefreshEnabled, setSavedAutoRefreshEnabled] = useState(true);
  // Generic CRM Leads page — qualified lead auto-assignment settings.
  const [assignStaffEnabled, setAssignStaffEnabled] = useState(true);
  const [assignStaffLogic, setAssignStaffLogic] = useState("round_robin");
  const [assignStaffLeadsPerUser, setAssignStaffLeadsPerUser] = useState(1);
  const [assignSettingsLoading, setAssignSettingsLoading] = useState(false);
  const [dealsByContact, setDealsByContact] = useState({});
  const [bookingValueByContact, setBookingValueByContact] = useState({});
  // TMC instalment paid totals keyed by parent contact email  supplements
  // itinerary advancePaidAmount for leads that have no itinerary row yet.
  const [tmcPaidByEmail, setTmcPaidByEmail] = useState({});
  const [editing, setEditing] = useState(null);
  const [editForm, setEditForm] = useState({
    name: "",
    email: "",
    company: "",
    title: "",
    source: "",
    customFields: {},
  });
  const [editFieldErrors, setEditFieldErrors] = useState({});
  const [editSaving, setEditSaving] = useState(false);
  // Generic and Travel tenant-scoped Lead custom fields (Settings > Lead
  // Fields). Wellness uses its separate patient field surfaces.
  const [customFieldDefs, setCustomFieldDefs] = useState([]);
  const [tenantFieldConfig, setTenantFieldConfig] = useState(null);
  const [genericFieldConfigCatalog, setGenericFieldConfigCatalog] = useState([]);
  useEffect(() => {
    if (!isGeneric) return;
    let active = true;
    fetchApi(
      `/api/tenant-settings/${encodeURIComponent(GENERIC_FIELD_CONFIG_SETTING_KEY)}`,
      { silent: true },
    )
      .then((response) => {
        if (!active || !response?.value) return;
        const parsed = JSON.parse(response.value);
        if (parsed && typeof parsed === "object") setTenantFieldConfig(parsed);
      })
      .catch(() => {
        if (active) setTenantFieldConfig(null);
      });
    return () => {
      active = false;
    };
  }, [isGeneric]);
  useEffect(() => {
    if (!isGeneric) {
      setGenericFieldConfigCatalog([]);
      return undefined;
    }
    let active = true;
    fetchApi("/api/table-column-prefs/leads", { silent: true })
      .then((response) => {
        if (active) {
          setGenericFieldConfigCatalog(
            Array.isArray(response?.availableColumns) ? response.availableColumns : [],
          );
        }
      })
      .catch(() => {
        if (active) setGenericFieldConfigCatalog([]);
      });
    return () => {
      active = false;
    };
  }, [isGeneric]);
  const createLeadFieldCatalog = useMemo(() => {
    const availableSystemFields = new Map(
      genericFieldConfigCatalog.map((field) => [field.key, field]),
    );
    const coreKeys = new Set(["name", "email", "company", "title", "phone", "website", "source"]);
    const systemFields = GENERIC_LEAD_QUICK_ADD_FIELDS
      .filter((field) => coreKeys.has(field.key) || availableSystemFields.has(field.key))
      .map((field) => ({
        ...field,
        label: coreKeys.has(field.key)
          ? field.label
          : availableSystemFields.get(field.key)?.label || field.label,
        configId: field.key,
        required: field.key === "name" || field.key === "email",
        lockedVisible: field.key === "name" || field.key === "email",
        lockedRequired: field.key === "name",
      }));
    return [
      ...systemFields,
      ...customFieldDefs.map((field) => ({
        key: `custom:${field.fieldKey}`,
        configId: `custom:${field.id}`,
        label: field.label,
        required: Boolean(field.isRequired),
        lockedVisible: false,
        lockedRequired: false,
      })),
    ];
  }, [customFieldDefs, genericFieldConfigCatalog, tenantFieldConfig]);
  const tenantQuickAddSnapshot = useMemo(() => {
    const overrides = tenantFieldConfig?.fieldOverrides || {};
    return Object.fromEntries(
      createLeadFieldCatalog.map((field) => [
        field.key,
        field.lockedVisible ||
          Boolean(
            overrides[field.configId]?.quickAdd ??
            DEFAULT_CREATE_LEAD_VISIBLE_FIELDS.includes(field.key),
          ),
      ]),
    );
  }, [createLeadFieldCatalog, tenantFieldConfig]);
  const createLeadVisibleFieldKeys = useMemo(() => {
    const overrides = tenantFieldConfig?.fieldOverrides || {};
    const hasSavedVisibility = Array.isArray(savedCreateLeadFieldPrefs.visible);
    const saved = hasSavedVisibility
      ? new Set(savedCreateLeadFieldPrefs.visible)
      : new Set(
          createLeadFieldCatalog
            .filter((field) => tenantQuickAddSnapshot[field.key])
            .map((field) => field.key),
        );
    if (hasSavedVisibility) {
      const previousQuickAdd = savedCreateLeadFieldPrefs.quickAddSnapshot;
      for (const field of createLeadFieldCatalog) {
        const current = tenantQuickAddSnapshot[field.key];
        if (
          previousQuickAdd &&
          typeof previousQuickAdd[field.key] === "boolean"
        ) {
          if (previousQuickAdd[field.key] === current) continue;
          if (current) saved.add(field.key);
          else saved.delete(field.key);
        } else if (typeof overrides[field.configId]?.quickAdd === "boolean") {
          // Migrate older personal preferences: explicit tenant Quick-add
          // selections win, while fields without a tenant override keep the
          // user's existing Customize-fields choice.
          if (current) saved.add(field.key);
          else saved.delete(field.key);
        }
      }
    }
    return createLeadFieldCatalog
      .filter((field) => field.lockedVisible || saved.has(field.key))
      .map((field) => field.key);
  }, [
    createLeadFieldCatalog,
    savedCreateLeadFieldPrefs.quickAddSnapshot,
    savedCreateLeadFieldPrefs.visible,
    tenantFieldConfig,
    tenantQuickAddSnapshot,
  ]);
  const createLeadVisibleFieldSet = useMemo(
    () => new Set(createLeadVisibleFieldKeys),
    [createLeadVisibleFieldKeys],
  );
  const tenantRequiredSnapshot = useMemo(() => {
    const overrides = tenantFieldConfig?.fieldOverrides || {};
    return Object.fromEntries(
      createLeadFieldCatalog.flatMap((field) => {
        const override = overrides[field.configId];
        if (
          !override ||
          (!Object.prototype.hasOwnProperty.call(override, "required") &&
            !Object.prototype.hasOwnProperty.call(override, "isRequired"))
        ) return [];
        return [[field.key, Boolean(override.required ?? override.isRequired)]];
      }),
    );
  }, [createLeadFieldCatalog, tenantFieldConfig]);
  const createLeadRequiredFieldKeys = useMemo(() => {
    const overrides = tenantFieldConfig?.fieldOverrides || {};
    const hasTenantRequiredConfig = Object.values(overrides).some(
      (value) =>
        value &&
        (Object.prototype.hasOwnProperty.call(value, "required") ||
          Object.prototype.hasOwnProperty.call(value, "isRequired")),
    );
    const saved = Array.isArray(savedCreateLeadFieldPrefs.required)
      ? new Set(savedCreateLeadFieldPrefs.required)
      : hasTenantRequiredConfig
        ? new Set(
            createLeadFieldCatalog
              .filter(
                (field) =>
                  overrides[field.configId]?.required ??
                  overrides[field.configId]?.isRequired ??
                  field.required,
              )
              .map((field) => field.key),
          )
        : new Set(
            createLeadFieldCatalog
              .filter((field) => field.required)
              .map((field) => field.key),
          );
    if (Array.isArray(savedCreateLeadFieldPrefs.required)) {
      const previousRequired = savedCreateLeadFieldPrefs.requiredSnapshot;
      for (const field of createLeadFieldCatalog) {
        const current = tenantRequiredSnapshot[field.key];
        if (typeof current !== "boolean") continue;
        if (
          previousRequired &&
          typeof previousRequired[field.key] === "boolean" &&
          previousRequired[field.key] === current
        ) continue;
        if (current) saved.add(field.key);
        else saved.delete(field.key);
      }
    }
    return createLeadFieldCatalog
      .filter(
        (field) =>
          createLeadVisibleFieldSet.has(field.key) &&
          (field.lockedRequired || saved.has(field.key)),
      )
      .map((field) => field.key);
  }, [
    createLeadFieldCatalog,
    createLeadVisibleFieldSet,
    savedCreateLeadFieldPrefs.required,
    savedCreateLeadFieldPrefs.requiredSnapshot,
    tenantFieldConfig,
    tenantRequiredSnapshot,
  ]);
  const createLeadRequiredFieldSet = useMemo(
    () => new Set(createLeadRequiredFieldKeys),
    [createLeadRequiredFieldKeys],
  );
  const createLeadAdditionalSystemFields = useMemo(() => {
    const dedicatedFieldKeys = new Set([
      "name",
      "email",
      "company",
      "title",
      "phone",
      "website",
      "source",
    ]);
    return createLeadFieldCatalog.filter(
      (field) =>
        !dedicatedFieldKeys.has(field.key) &&
        !field.key.startsWith("custom:") &&
        createLeadVisibleFieldSet.has(field.key),
    );
  }, [createLeadFieldCatalog, createLeadVisibleFieldSet]);
  // Generic + Travel "Customize table" column-visibility picker
  // (personal per-user preference  see components/ColumnPicker.jsx).
  // null = "not loaded yet, show every builtin column" so the table never
  // flashes empty while the preference GET is in flight.
  const leadsColumnOrderStorageKey = `${LEADS_COLUMN_ORDER_STORAGE_PREFIX}.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`;
  const [visibleColumns, setVisibleColumns] = useState(() =>
    readLeadsColumnOrder(leadsColumnOrderStorageKey),
  );
  const [leadColumnCatalog, setLeadColumnCatalog] = useState([]);
  // Table-header drag-to-reorder is temporarily disabled. Keep the saved
  // visible-column order because the table still consumes preferences from
  // Customize table, where column reordering remains available.
  // const [draggedLeadColumnKey, setDraggedLeadColumnKey] = useState(null);
  // const [dropLeadColumnKey, setDropLeadColumnKey] = useState(null);
  const [sortConfig, setSortConfig] = useState(restoredLeadsTableState.sortConfig || { key: null, direction: null });
  const applyingLeadsUrlStateRef = useRef(hasInitialQueryFilters);
  const pendingInitialQueryHydrationRef = useRef(hasInitialQueryFilters);

  // Query parameters are the canonical list state. Rehydrate these controls
  // when browser Back/Forward changes the current /leads history entry.
  useEffect(() => {
    if ((!isTravel && !isGeneric) || location.pathname !== "/leads") return;
    const next = readLeadsTableStateFromQuery(location.search, {
      includeMedium: isGeneric,
    });
    if (!next) return;
    applyingLeadsUrlStateRef.current = true;
    setSearchTerm(next.searchTerm);
    setNameStartsWith(next.nameStartsWith);
    setSourceFilter(next.sourceFilter);
    if (isTravel) setSubBrandFilter(next.subBrandFilter);
    setStageFilter(next.stageFilter);
    setCampaignFilter(next.campaignFilter);
    setLeadStatusFilter(next.leadStatusFilter);
    setAssigneeFilter(next.assigneeFilter);
    setScoreMin(next.scoreMin);
    setScoreMax(next.scoreMax);
    setAdvancedFilters((current) =>
      JSON.stringify(current) === JSON.stringify(next.advancedFilters)
        ? current
        : next.advancedFilters,
    );
    setSortConfig((current) =>
      current.key === next.sortConfig.key &&
      current.direction === next.sortConfig.direction
        ? current
        : next.sortConfig,
    );
  }, [isGeneric, isTravel, location.pathname, location.search]);

  // Keep pagination, rows-per-page, search, filters, and sorting together in
  // one URL update. replace avoids a history entry for every search keystroke;
  // explicit page navigation below uses push semantics.
  useEffect(() => {
    if ((!isTravel && !isGeneric) || location.pathname !== "/leads") return;
    if (applyingLeadsUrlStateRef.current) {
      applyingLeadsUrlStateRef.current = false;
      return;
    }
    if (pendingInitialQueryHydrationRef.current) {
      if (JSON.stringify(advancedFilters) !== initialQueryFiltersJson) return;
      pendingInitialQueryHydrationRef.current = false;
    }
    setDrillParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set("page", String(Math.max(0, leadsPage) + 1));
        next.set(
          "limit",
          String(isGeneric ? genericLeadsPageSize : leadsPageSize),
        );
        setOptionalQueryParam(next, "q", searchTerm);
        setOptionalQueryParam(next, "nameStartsWith", nameStartsWith);
        setOptionalQueryParam(next, "source", sourceFilter);
        setOptionalQueryParam(next, "subBrand", isTravel ? subBrandFilter : "");
        setOptionalQueryParam(next, "stage", stageFilter);
        setOptionalQueryParam(next, "campaign", campaignFilter);
        setOptionalQueryParam(next, "leadStatus", leadStatusFilter);
        setOptionalQueryParam(next, "assignee", assigneeFilter);
        setOptionalQueryParam(next, "scoreMin", scoreMin);
        setOptionalQueryParam(next, "scoreMax", scoreMax);
        if (advancedFilters.length) {
          next.set(
            "filters",
            JSON.stringify(
              advancedFilters.map(({ field, operator, values }) => ({
                field,
                operator,
                values,
              })),
            ),
          );
        } else {
          next.delete("filters");
        }
        setOptionalQueryParam(next, "sortBy", sortConfig.key);
        setOptionalQueryParam(next, "sortDirection", sortConfig.direction);
        return next.toString() === previous.toString() ? previous : next;
      },
      { replace: true },
    );
  }, [
    advancedFilters,
    assigneeFilter,
    campaignFilter,
    genericLeadsPageSize,
    isGeneric,
    isTravel,
    initialQueryFiltersJson,
    leadStatusFilter,
    leadsPage,
    leadsPageSize,
    location.pathname,
    nameStartsWith,
    scoreMax,
    scoreMin,
    searchTerm,
    setDrillParams,
    sortConfig.direction,
    sortConfig.key,
    sourceFilter,
    stageFilter,
    subBrandFilter,
  ]);
  const [headerMenuState, setHeaderMenuState] = useState(null);
  const [headerMenuSubmenu, setHeaderMenuSubmenu] = useState(null);
  const [headerMenuSearch, setHeaderMenuSearch] = useState("");
  const [headerFilterRequest, setHeaderFilterRequest] = useState(null);
  const [renameFieldState, setRenameFieldState] = useState(null);

  // Keep the last known order available while pagination requests are in
  // flight and if the Leads route is remounted for a different page. The
  // server preference remains authoritative; this snapshot only prevents a
  // transient/default layout from replacing the user's saved order.
  useEffect(() => {
    if (!supportsColumnCustomization || !Array.isArray(visibleColumns)) return;
    try {
      window.sessionStorage.setItem(
        leadsColumnOrderStorageKey,
        JSON.stringify(visibleColumns),
      );
    } catch {
      // Storage can be unavailable in privacy-restricted browser contexts.
    }
  }, [
    leadsColumnOrderStorageKey,
    supportsColumnCustomization,
    visibleColumns,
  ]);

  // Drill-down entry from the Lead Reports cluster: a report row links here
  // with the filter it represents, e.g.
  //   /leads?callStatus=qualified&returnTo=%2Flead-reports&returnLabel=Lead+Funnel
  // Seeding the existing filter state (rather than adding a parallel filter
  // path) means the dropdowns visibly reflect what's applied and the user can
  // widen or clear it from the normal controls.
  useEffect(() => {
    if (resettingDrawerFiltersRef.current) {
      if (!drillParams.has("webForm") && !drillParams.has("filters")) resettingDrawerFiltersRef.current = false;
      return;
    }
    const urlState = readLeadsTableStateFromQuery(location.search, {
      includeMedium: isGeneric,
    });
    const urlMediumFilter = urlState?.advancedFilters?.find(
      (filter) => filter?.field === "medium",
    );
    const urlCallStatusFilter = urlState?.advancedFilters?.find(
      (filter) => filter?.field === "callifiedLeadStatus",
    );
    const hasSerializedFilters = new URLSearchParams(location.search).has("filters");
    const callStatus = drillParams.get("callStatus");
    const source = drillParams.get("source");
    const assignee = drillParams.get("assignee");
    const webForm = drillParams.get("webForm");
    const medium = isGeneric ? String(drillParams.get("medium") || "").trim() : "";
    const hasCallStatusFilter = advancedFilters.some(
      (filter) => filter?.field === "callifiedLeadStatus",
    );
    const hasMediumFilter = advancedFilters.some(
      (filter) => filter?.field === "medium",
    );
    if (callStatus && !urlCallStatusFilter && !hasCallStatusFilter && !hasSerializedFilters && !drillParams.has("filters") && !hasInitialQueryFilters) {
      setLeadStatusFilter(normalizeCallStatus(callStatus));
    }
    if (source) setSourceFilter(source);
    if (assignee) setAssigneeFilter(assignee);
    if (medium && !urlMediumFilter && !hasMediumFilter && !hasSerializedFilters && !drillParams.has("filters") && !hasInitialQueryFilters) {
      setAdvancedFilters((prev) => [
        ...prev.filter((filter) => filter?.field !== "medium"),
        {
          field: "medium",
          label: "Medium",
          kind: "text",
          operator: "contains",
          values: [medium],
          valueLabels: [medium],
        },
      ]);
    }
    if (webForm) {
      // A Web Forms modal opens Leads as a deep link. Replace a previously
      // persisted web-form filter so the link always represents the form the
      // user just selected; unrelated advanced filters remain active.
      setAdvancedFilters((prev) => {
        const currentWebFormFilters = prev.filter(
          (filter) => filter?.field === "webForm",
        );
        if (
          currentWebFormFilters.length === 1 &&
          currentWebFormFilters[0].operator === "contains" &&
          currentWebFormFilters[0].values?.length === 1 &&
          String(currentWebFormFilters[0].values[0]) === webForm
        ) {
          return prev;
        }
        return [
          ...prev.filter((filter) => filter?.field !== "webForm"),
          { field: "webForm", operator: "contains", values: [webForm] },
        ];
      });
    }
    // Read once per URL — re-running on every render would fight the user's
    // own changes to the dropdowns.
  }, [advancedFilters, drillParams, hasInitialQueryFilters, initialQueryFiltersJson, isGeneric, location.search]);

  useEffect(() => {
    if (columnLayoutStorageOwnerKey !== columnLayoutStorageKey) return;
    try {
      window.localStorage.setItem(
        columnLayoutStorageKey,
        JSON.stringify(columnLayout),
      );
    } catch (_err) {
      // Layout persistence is a convenience; table interaction should still work.
    }
  }, [columnLayout, columnLayoutStorageKey, columnLayoutStorageOwnerKey]);
  useEffect(() => {
    if (!supportsColumnCustomization) {
      setLeadColumnCatalog([]);
    }
  }, [supportsColumnCustomization]);
  useEffect(
    () => () => {
      if (!resizeStateRef.current) return;
      window.removeEventListener("mousemove", resizeStateRef.current.onMove);
      window.removeEventListener("mouseup", resizeStateRef.current.onUp);
    },
    [],
  );
  const getColumnDefaultWidth = (key) =>
    LEADS_COLUMN_DEFAULT_WIDTHS[key] || (key.startsWith("cf_") ? 150 : 140);
  const autoFitLeadColumnWidths = useMemo(() => {
    const canvas =
      typeof document !== "undefined" ? document.createElement("canvas") : null;
    const context = canvas?.getContext("2d");
    const sampleText =
      typeof document !== "undefined"
        ? document.querySelector(
            ".leads-table--scrollable .inline-cell-editor-display > span",
          )
        : null;
    const sampleStyle = sampleText ? window.getComputedStyle(sampleText) : null;
    const fontSize = sampleStyle?.fontSize || "13px";
    const fontFamily = sampleStyle?.fontFamily || "sans-serif";
    const letterSpacing = Number.parseFloat(sampleStyle?.letterSpacing) || 0;
    const textWidth = (value, weight = 400) => {
      const text = String(value);
      if (!context)
        return text.length * (Number.parseFloat(fontSize) || 13) * 0.5;
      context.font = `${weight} ${fontSize} ${fontFamily}`;
      return (
        context.measureText(text).width +
        Math.max(0, text.length - 1) * letterSpacing
      );
    };
    const longest = { name: "Name", phone: "Phone", email: "Email" };
    for (const lead of leads) {
      const name = String(lead?.name || "Unnamed lead");
      const phone = String(lead?.phone || "+ Add Phone");
      const email = String(lead?.email || "+ Add Email");
      if (textWidth(name, 700) > textWidth(longest.name, 700))
        longest.name = name;
      if (textWidth(phone) > textWidth(longest.phone)) longest.phone = phone;
      if (textWidth(email) > textWidth(longest.email)) longest.email = email;
    }
    const nameValueWidth =
      textWidth(longest.name, 700) +
      16 +
      10 +
      6 +
      18 +
      16 +
      10 +
      (isGeneric ? 40 : 0);
    const nameHeaderWidth = textWidth("Name", 500) + 16 + 16 + 13 + 8 + 28;
    // Reserve room for cell/wrapper padding and both compact action icons so
    // the longest full value stays visible without running under the buttons.
    const copyableCellReservedWidth = 60;
    const phoneValueWidth =
      textWidth(longest.phone) + copyableCellReservedWidth;
    const phoneHeaderWidth = textWidth("Phone", 500) + 16 + 28 + 8;
    const emailValueWidth =
      textWidth(longest.email) + copyableCellReservedWidth;
    const emailHeaderWidth = textWidth("Email", 500) + 16 + 28 + 8;
    return {
      name: Math.ceil(
        Math.max(LEADS_NAME_COLUMN_MIN_WIDTH, nameValueWidth, nameHeaderWidth),
      ),
      phone: Math.ceil(
        Math.max(LEADS_COLUMN_MIN_WIDTH, phoneValueWidth, phoneHeaderWidth),
      ),
      email: Math.ceil(
        Math.max(LEADS_COLUMN_MIN_WIDTH, emailValueWidth, emailHeaderWidth),
      ),
    };
  }, [isGeneric, leads]);
  useEffect(() => {
    setColumnLayout((current) => {
      const widths = current.widths || {};
      const nextWidths = { ...widths };
      let changed = false;
      // Generic CRM starts from the reference-sized percentage pane and only
      // gets a stored pixel width after the user explicitly resizes it.
      if (
        !isGeneric &&
        !isWellness &&
        widths.name !== autoFitLeadColumnWidths.name
      ) {
        nextWidths.name = autoFitLeadColumnWidths.name;
        changed = true;
      }
      if (widths.phone !== autoFitLeadColumnWidths.phone) {
        nextWidths.phone = autoFitLeadColumnWidths.phone;
        changed = true;
      }
      if (!changed) return current;
      return {
        ...current,
        widths: nextWidths,
      };
    });
  }, [autoFitLeadColumnWidths, isGeneric, isWellness]);
  const getColumnWidth = (key) => {
    if (columnLayout.collapsed?.[key]) return LEADS_COLUMN_COLLAPSED_WIDTH;
    const configuredWidth =
      Number(columnLayout.widths?.[key]) || getColumnDefaultWidth(key);
    if (key === "name") {
      const manuallySizedWidth = Number(columnLayout.widths?.[key]) || 0;
      if (isWellness) {
        return Math.min(Math.max(manuallySizedWidth || 320, 280), 520);
      }
      return Math.max(
        autoFitLeadColumnWidths[key],
        manuallySizedWidth,
        isGeneric ? 320 : 0,
      );
    }
    if (key === "phone") {
      const manuallySizedWidth = Number(columnLayout.widths?.[key]) || 0;
      return Math.max(
        autoFitLeadColumnWidths[key],
        manuallySizedWidth,
        isGeneric ? getColumnDefaultWidth(key) : 0,
      );
    }
    if (key === "email" && isGeneric) {
      const manuallySizedWidth = Number(columnLayout.widths?.[key]) || 0;
      return Math.max(
        autoFitLeadColumnWidths.email,
        manuallySizedWidth,
        getColumnDefaultWidth(key),
      );
    }
    if (key === "actions") {
      return Math.max(
        configuredWidth,
        isTravel
          ? LEADS_TRAVEL_ACTIONS_COLUMN_WIDTH
          : LEADS_ACTIONS_COLUMN_WIDTH,
      );
    }
    if (key === "source") {
      return Math.max(configuredWidth, LEADS_SOURCE_COLUMN_MIN_WIDTH);
    }
    if (key === "assignedTo") {
      return Math.max(configuredWidth, LEADS_ASSIGNED_COLUMN_MIN_WIDTH);
    }
    if (isGeneric && LEADS_GENERIC_LABEL_MIN_WIDTHS[key]) {
      return Math.max(
        configuredWidth,
        getColumnDefaultWidth(key),
        LEADS_GENERIC_LABEL_MIN_WIDTHS[key],
      );
    }
    // Generic CRM columns keep their reference/default width as the minimum.
    // This prevents saved or dragged widths from reducing fields such as
    // Email to a few characters. Explicitly collapsed columns still return
    // LEADS_COLUMN_COLLAPSED_WIDTH above; wellness Name uses its own bounded pane.
    return isGeneric
      ? Math.max(configuredWidth, getColumnDefaultWidth(key))
      : configuredWidth;
  };
  const setColumnWidth = (key, width) => {
    const minWidth =
      key === "actions"
        ? LEADS_ACTIONS_COLUMN_WIDTH
        : key === "name"
          ? isWellness
            ? 280
            : LEADS_NAME_COLUMN_MIN_WIDTH
          : key === "phone"
            ? autoFitLeadColumnWidths[key]
            : key === "source"
              ? LEADS_SOURCE_COLUMN_MIN_WIDTH
              : key === "assignedTo"
                ? LEADS_ASSIGNED_COLUMN_MIN_WIDTH
                : LEADS_COLUMN_MIN_WIDTH;
    const maxWidth =
      key === "name" && isWellness
        ? 520
        : isGeneric && key === "name"
          ? 1400
          : Number.POSITIVE_INFINITY;
    const genericLabelMinWidth = isGeneric
      ? LEADS_GENERIC_LABEL_MIN_WIDTHS[key] || 0
      : 0;
    const genericColumnMinWidth = isGeneric ? getColumnDefaultWidth(key) : 0;
    const nextWidth = Math.max(
      minWidth,
      genericLabelMinWidth,
      genericColumnMinWidth,
      Math.min(Math.round(width), maxWidth),
    );
    setColumnLayout((prev) => ({
      ...prev,
      widths: { ...(prev.widths || {}), [key]: nextWidth },
      collapsed: { ...(prev.collapsed || {}), [key]: false },
      genericNameWidthUserSet:
        prev.genericNameWidthUserSet || (isGeneric && key === "name"),
    }));
  };
  const startColumnResize = (key, event) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const renderedNameWidth =
      (isGeneric || isWellness) && key === "name"
        ? event.currentTarget.closest("th")?.getBoundingClientRect().width
        : 0;
    const startWidth = renderedNameWidth || getColumnWidth(key);
    const onMove = (moveEvent) => {
      setColumnWidth(key, startWidth + moveEvent.clientX - startX);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      resizeStateRef.current = null;
    };
    resizeStateRef.current = { onMove, onUp };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const handleCustomFieldChangeNew = (fieldKey, value) => {
    setNewLead((prev) => ({
      ...prev,
      customFields: {
        ...(prev.customFields || {}),
        [fieldKey]: value,
      },
    }));
  };
  const handleCustomFieldChangeEdit = (fieldKey, value) => {
    setEditForm((prev) => ({
      ...prev,
      customFields: {
        ...(prev.customFields || {}),
        [fieldKey]: value,
      },
    }));
  };
  // #600  Initial source defaults differ per vertical: wellness leads
  // typically arrive walk-in/WhatsApp; generic CRM leads default to Organic.
  const emptyNewLead = {
    name: "",
    email: "",
    phone: "",
    company: "",
    title: "",
    countryCode: isWellness || isTravel ? "+91" : "+1",
    source: isWellness ? "walk-in" : isTravel ? "tmc_registration" : "Organic",
    status: isGeneric ? "New" : "Lead",
    ...(isGeneric ? { website: "" } : {}),
    treatmentOfInterest: "",
    preferredLocationId: "",
    preferredPractitionerId: "",
    customFields: {},
  };
  const [newLead, setNewLead] = useState(() =>
    isGeneric
      ? { ...emptyNewLead, ...readCreateLeadDraft(createLeadDraftStorageKey) }
      : emptyNewLead,
  );
  useEffect(() => {
    if (!isGeneric) return;
    try {
      window.sessionStorage.setItem(createLeadDraftStorageKey, JSON.stringify(newLead));
    } catch {
      // The form remains usable when browser storage is unavailable.
    }
  }, [createLeadDraftStorageKey, isGeneric, newLead]);
  const clearCreateLeadDraft = () => {
    setNewLead({ ...emptyNewLead });
    setCreateFieldErrors({ name: "", phone: "" });
    setLeadDuplicate(null);
  };
  const [travelPhoneValid, setTravelPhoneValid] = useState(false);
  const travelPhoneInputRef = useRef(null);
  const createLeadModalRef = useRef(null);
  const travelModalScrollBeforePickerRef = useRef(0);
  const [travelCountryOpen, setTravelCountryOpen] = useState(false);
  const handleTravelCountryOpen = useCallback(() => {
    const modal = createLeadModalRef.current;
    travelModalScrollBeforePickerRef.current = modal?.scrollTop ?? 0;
    setTravelCountryOpen(true);
  }, []);
  const handleTravelCountryClose = useCallback(() => {
    setTravelCountryOpen(false);
    window.requestAnimationFrame(() => {
      const modal = createLeadModalRef.current;
      if (modal) modal.scrollTop = travelModalScrollBeforePickerRef.current;
    });
  }, []);
  useLayoutEffect(() => {
    const modal = createLeadModalRef.current;
    const input = travelPhoneInputRef.current?.getInput();
    if (!input) return;
    if (!travelCountryOpen) {
      input.style.setProperty("padding-left", "116px", "important");
      return;
    }
    const iti = input?.closest(".iti");
    const countryButton = iti?.querySelector(".iti__selected-country");
    const selectorId = countryButton?.getAttribute("aria-controls");
    const selector =
      (selectorId && document.getElementById(selectorId)) ||
      iti?.querySelector(".iti__country-selector");
    const phoneField = input?.closest(".create-lead-travel-phone");
    if (!modal || !selector || !phoneField) return;
    const searchInput = selector.querySelector(".iti__search-input");
    const previousPhonePadding = input.style.getPropertyValue("padding-left");
    const previousPhonePaddingPriority =
      input.style.getPropertyPriority("padding-left");
    const previousSearchPadding =
      searchInput?.style.getPropertyValue("padding-left") ?? "";
    const previousSearchPaddingPriority =
      searchInput?.style.getPropertyPriority("padding-left") ?? "";

    // The library positions its menu absolutely. Reserve its measured height
    // in the form so the source field and actions follow directly beneath it.
    const reserveMenuSpace = () => {
      input.style.setProperty("padding-left", "116px", "important");
      searchInput?.style.setProperty("padding-left", "44px", "important");
      const menuHeight = selector.getBoundingClientRect().height;
      // The form already has a 14px row gap; subtract it so this reservation
      // leaves only a small visual gap after the menu.
      if (menuHeight > 0)
        phoneField.style.marginBottom = `${Math.max(0, menuHeight - 6)}px`;
    };
    const frame = window.requestAnimationFrame(reserveMenuSpace);
    const countryList = selector.querySelector(".iti__country-list");
    if (countryList) countryList.scrollTop = 0;

    return () => {
      window.cancelAnimationFrame(frame);
      input.style.setProperty(
        "padding-left",
        previousPhonePadding,
        previousPhonePaddingPriority,
      );
      if (searchInput) {
        searchInput.style.setProperty(
          "padding-left",
          previousSearchPadding,
          previousSearchPaddingPriority,
        );
      }
      phoneField.style.marginBottom = "";
    };
  }, [travelCountryOpen]);
  const [createFieldErrors, setCreateFieldErrors] = useState({
    name: "",
    phone: "",
  });

  const getLeadFiltersQuery = (filterOverrides) => {
    const urlAdvancedFilters = readLeadsTableStateFromQuery(location.search, {
      includeMedium: isGeneric,
    })?.advancedFilters || [];
    const serializedMediumFilter = urlAdvancedFilters.find(
      (filter) => filter.field === "medium",
    );
    const effectiveAdvancedFilters =
      filterOverrides?.advancedFilters ??
      (serializedMediumFilter?.values?.length > 1
        ? urlAdvancedFilters
        : advancedFilters);
    const effectiveSearchTerm = filterOverrides?.searchTerm ?? searchTerm;
    const effectiveNameStartsWith =
      filterOverrides?.nameStartsWith ?? nameStartsWith;
    const effectiveSourceFilter =
      filterOverrides?.sourceFilter ?? sourceFilter;
    // Read drill-down parameters from the current URL, not the snapshot used
    // during the initial mount. Otherwise Reset leaves the old dashboard
    // medium filter in subsequent requests.
    const effectiveMediumFilter =
      filterOverrides?.mediumFilter ?? (isGeneric ? drillParams.get("medium") || "" : restoredLeadsTableState.mediumFilter || "");
    const queryAdvancedFilters =
      effectiveMediumFilter &&
      !effectiveAdvancedFilters.some((filter) => filter?.field === "medium")
        ? [
            ...effectiveAdvancedFilters,
            {
              field: "medium",
              operator: "contains",
              values: [effectiveMediumFilter],
            },
          ]
        : effectiveAdvancedFilters;
    const effectiveLeadStatusFilter =
      filterOverrides?.leadStatusFilter ?? leadStatusFilter;
    // Prefer the serialized URL filter when state is still hydrating; the
    // single-value dashboard drill-down must not mask a newer multi-select.
    const selectedMediumFilter = [...urlAdvancedFilters, ...queryAdvancedFilters].find(
      (filter) => filter.field === "medium",
    );
    const shouldUseDirectMediumFilter = Boolean(
      effectiveMediumFilter &&
        !drillParams.has("filters") &&
        !(serializedMediumFilter?.values?.length > 1) &&
        (!selectedMediumFilter ||
          (selectedMediumFilter.values?.length === 1 &&
            String(selectedMediumFilter.values[0]) === effectiveMediumFilter)),
    );
    const selectedCallStatusFilter = effectiveAdvancedFilters.find(
      (filter) => filter.field === "callifiedLeadStatus",
    );
    const shouldUseDirectCallStatusFilter = Boolean(
      effectiveLeadStatusFilter &&
        (!selectedCallStatusFilter ||
          (selectedCallStatusFilter.values?.length === 1 &&
            String(selectedCallStatusFilter.values[0]) === effectiveLeadStatusFilter)),
    );
    const effectiveCampaignFilter =
      filterOverrides?.campaignFilter ?? campaignFilter;
    const effectiveAssigneeFilter =
      filterOverrides?.assigneeFilter ?? assigneeFilter;
    const effectiveScoreMin = filterOverrides?.scoreMin ?? scoreMin;
    const effectiveScoreMax = filterOverrides?.scoreMax ?? scoreMax;
    const filtersQs =
      queryAdvancedFilters.length > 0
        ? `&filters=${encodeURIComponent(JSON.stringify(queryAdvancedFilters.map(({ field, operator, values }) => ({ field, operator, values }))))}`
        : "";
    const genericSearchQs =
      isGeneric && effectiveSearchTerm.trim()
        ? `&q=${encodeURIComponent(effectiveSearchTerm.trim())}`
        : "";
    const matchingCampaignIds =
      isGeneric && effectiveSearchTerm.trim()
        ? callifiedCampaigns
            .filter((campaign) =>
              String(campaign?.name || "")
                .toLowerCase()
                .includes(effectiveSearchTerm.trim().toLowerCase()),
            )
            .map((campaign) => Number(campaign.id))
            .filter(
              (campaignId) => Number.isInteger(campaignId) && campaignId > 0,
            )
            .slice(0, 100)
        : [];
    const campaignSearchQs = matchingCampaignIds.length
      ? `&callifiedCampaignIds=${matchingCampaignIds.join(",")}`
      : "";
    const genericFilterQs = isGeneric
      ? `${effectiveNameStartsWith ? `&nameStartsWith=${encodeURIComponent(effectiveNameStartsWith)}` : ""}${effectiveSourceFilter ? `&leadSource=${encodeURIComponent(effectiveSourceFilter)}` : ""}${shouldUseDirectMediumFilter ? `&medium=${encodeURIComponent(effectiveMediumFilter)}` : ""}${effectiveCampaignFilter ? `&callifiedCampaignId=${encodeURIComponent(effectiveCampaignFilter)}` : ""}${shouldUseDirectCallStatusFilter ? `&callifiedLeadStatus=${encodeURIComponent(effectiveLeadStatusFilter)}` : ""}${effectiveAssigneeFilter === "unassigned" ? "&unassigned=true" : effectiveAssigneeFilter ? `&assignedToId=${encodeURIComponent(effectiveAssigneeFilter)}` : ""}${effectiveScoreMin !== "" ? `&scoreMin=${encodeURIComponent(effectiveScoreMin)}` : ""}${effectiveScoreMax !== "" ? `&scoreMax=${encodeURIComponent(effectiveScoreMax)}` : ""}`
      : "";
    // Keep converted contacts visible in Generic and Wellness Leads views.
    const crmStatusQs = includesAllCrmStatuses
      ? "&includeCrmStatuses=true"
      : "";
    return `${genericSearchQs}${campaignSearchQs}${genericFilterQs}${filtersQs}${crmStatusQs}${isGeneric && duplicateOnly ? "&duplicateOnly=1" : ""}`;
  };

  const leadFiltersQuery = getLeadFiltersQuery();
  const [selectingAllResults, setSelectingAllResults] = useState(false);
  const allResultsRequest = useRef(null);
  useEffect(() => {
    if (!isGeneric) return;
    setSelectedLeads((previous) => previous.length ? [] : previous);
    setSelectingAllResults(false);
    return () => {
      allResultsRequest.current?.abort();
      allResultsRequest.current = null;
    };
  }, [isGeneric, leadFiltersQuery]);

  const fetchLeads = async ({
    background = false,
    reportRefreshFailure = false,
    pageOverride,
    filterOverrides = null,
    callifiedStatusOnly = false,
  } = {}) => {
    const requestSequence = callifiedStatusOnly
      ? leadRequestSequenceRef.current
      : ++leadRequestSequenceRef.current;
    if (!background) setLoading(true);
    try {
      const filtersQuery = getLeadFiltersQuery(filterOverrides);
      const genericSortQs =
        isGeneric &&
        GENERIC_LEAD_SERVER_SORT_KEYS.has(sortConfig.key) &&
        sortConfig.direction
          ? `&sortBy=${encodeURIComponent(sortConfig.key)}&sortDirection=${sortConfig.direction}`
          : "";
      const paginationQs = isGeneric
        ? `&page=${pageOverride ?? leadsPage + 1}&limit=${genericLeadsPageSize}&groupEmail=1`
        : "&page=1&limit=500";
      const data = await fetchApi(
        `/api/contacts?status=Lead${paginationQs}${genericSortQs}${filtersQuery}`,
      );
      if (isGeneric && duplicateOnly && data?.duplicateOnly !== true) {
        throw new Error("Duplicate filtering is unavailable. Restart the local backend and try again.");
      }
      let rows = Array.isArray(data)
        ? data
        : Array.isArray(data?.data)
          ? data.data
          : [];
      // Wellness and travel still use client-side search, sorting, and
      // pagination. Load each API page so datasets larger than the API's
      // 500-row page cap remain available to those controls.
      if (!isGeneric && !Array.isArray(data)) {
        const totalPages = Math.max(1, Number(data?.totalPages) || 1);
        for (let firstPage = 2; firstPage <= totalPages; firstPage += 4) {
          if (requestSequence !== leadRequestSequenceRef.current) {
            return callifiedStatusOnly ? [] : rows;
          }
          const pageNumbers = Array.from(
            { length: Math.min(4, totalPages - firstPage + 1) },
            (_, index) => firstPage + index,
          );
          const pageResults = await Promise.all(
            pageNumbers.map((page) =>
              fetchApi(
                `/api/contacts?status=Lead&page=${page}&limit=500${genericSortQs}${filtersQuery}`,
                { silent: true },
              ),
            ),
          );
          rows = rows.concat(
            ...pageResults.map((pageData) =>
              Array.isArray(pageData)
                ? pageData
                : Array.isArray(pageData?.data)
                  ? pageData.data
                  : [],
            ),
          );
        }
      }
      if (requestSequence !== leadRequestSequenceRef.current) {
        return callifiedStatusOnly ? [] : rows;
      }
      if (callifiedStatusOnly) {
        const freshById = new Map(rows.map((row) => [String(row.id), row]));
        setLeads((previousRows) => previousRows.map((previous) =>
          mergeCallifiedStatusFields(previous, freshById.get(String(previous.id))) || previous,
        ));
        setPreviewLead((previous) =>
          mergeCallifiedStatusFields(
            previous,
            previous ? freshById.get(String(previous.id)) : null,
          ) || previous,
        );
        return rows;
      }
      if (isGeneric) {
        const contactIds = rows
          .map((row) => Number(row.id))
          .filter((id) => Number.isInteger(id) && id > 0)
          .slice(0, 100);
        if (contactIds.length) {
          fetchApi(
            `/api/pickup-plot-inventory/lead-status?contactIds=${contactIds.join(",")}`,
            { silent: true },
          )
            .then((statusData) => {
              if (requestSequence !== leadRequestSequenceRef.current) return;
              const customers = Array.isArray(statusData?.customers)
                ? statusData.customers
                : [];
              setPickupLocationOptions(
                Array.isArray(statusData?.pickupLocations)
                  ? statusData.pickupLocations
                  : [],
              );
              setPickupPlotStatusByContact(
                new Map(
                  customers.map((customer) => [
                    Number(customer.contactId),
                    customer,
                  ]),
                ),
              );
            })
            .catch(() => {
              if (requestSequence === leadRequestSequenceRef.current) {
                setPickupPlotStatusByContact(new Map());
                setPickupLocationOptions([]);
              }
            });
        } else {
          setPickupPlotStatusByContact(new Map());
          setPickupLocationOptions([]);
        }
      }
      if (isGeneric) {
        setLeadPagination({
          filtersQuery,
          total: Number.isFinite(Number(data?.total))
            ? Number(data.total)
            : rows.length,
          leadTotal: Number.isFinite(Number(data?.leadTotal)) ? Number(data.leadTotal)
            : Number.isFinite(Number(data?.total)) ? Number(data.total) : rows.length,
          totalPages: Math.max(
            1,
            Number.isFinite(Number(data?.totalPages))
              ? Number(data.totalPages)
              : 1,
          ),
          page: Number.isFinite(Number(data?.page))
            ? Number(data.page)
            : (pageOverride ?? leadsPage + 1),
          limit: genericLeadsPageSize,
        });
      }
      let mergedRows = rows;
      setLeads((previousRows) => {
        const previousById = new Map(previousRows.map((row) => [row.id, row]));
        mergedRows = rows.map((row) => {
          const previous = previousById.get(row.id);
          if (!previous?.updatedAt) return row;
          const previousTime = new Date(previous.updatedAt).getTime();
          const serverTime = new Date(row.updatedAt).getTime();
          // A background refresh can finish with a stale/missing timestamp
          // while the edit response is already visible locally. Keep the
          // newer value until the API catches up.
          if (
            !Number.isFinite(serverTime) ||
            (Number.isFinite(previousTime) && previousTime > serverTime)
          ) {
            return { ...row, updatedAt: previous.updatedAt };
          }
          return row;
        });
        return mergedRows;
      });
      return mergedRows;
    } catch (error) {
      if (reportRefreshFailure) throw new Error("Failed to refresh leads");
      if (requestSequence === leadRequestSequenceRef.current && isGeneric && duplicateOnly) {
        setLeads([]);
        setLeadPagination((previous) => ({ ...previous, total: 0, leadTotal: 0, totalPages: 1, page: 1 }));
        notify.error(error?.message || "Failed to load duplicate leads");
      }
      if (requestSequence === leadRequestSequenceRef.current && !background) {
        notify.error("Failed to load leads");
      }
      return [];
    } finally {
      if (!callifiedStatusOnly && requestSequence === leadRequestSequenceRef.current) {
        setLoading(false);
      }
    }
  };

  const loadLeadTagCatalog = useCallback(async () => {
    try {
      if (isGeneric) {
        const data = await fetchApi("/api/contacts/tags", { silent: true });
        const rows = Array.isArray(data?.tags)
          ? data.tags
          : Array.isArray(data)
            ? data
            : [];
        const names = [];
        const colors = {};
        const seen = new Set();
        for (const row of rows) {
          const tag = cleanLeadTagInput(row?.name || row);
          if (!tag) continue;
          const key = tag.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          names.push(tag);
          if (/^#[0-9a-f]{6}$/i.test(String(row?.color || ""))) {
            colors[key] = String(row.color).toLowerCase();
          }
        }
        names.sort((a, b) => a.localeCompare(b));
        setLeadTagCatalog(names);
        setLeadTagColors(colors);
        return;
      }
      const data = await fetchApi(
        "/api/contacts/filter-values/tags?status=Lead",
        { silent: true },
      );
      const rows = Array.isArray(data?.values)
        ? data.values
        : Array.isArray(data)
          ? data
          : [];
      const seen = new Set();
      const tags = [];
      for (const row of rows) {
        const tag = cleanLeadTagInput(row?.label || row?.value || row);
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push(tag);
      }
      tags.sort((a, b) => a.localeCompare(b));
      setLeadTagCatalog(tags);
      setLeadTagColors({});
    } catch {
      setLeadTagCatalog([]);
      setLeadTagColors({});
    }
  }, [isGeneric]);

  const fetchStaff = useCallback(async () => {
    const requestId = ++staffRequestId.current;
    try {
      const endpoint =
        isTravel && !isAdmin && canAssignLead
          ? "/api/contacts/assignees"
          : "/api/staff";
      const data = await fetchApi(endpoint);
      if (requestId === staffRequestId.current)
        setStaff(Array.isArray(data) ? data : []);
    } catch {
      if (requestId === staffRequestId.current) setStaff([]);
    }
  }, [isTravel, isAdmin, canAssignLead]);

  useEffect(() => {
    fetchStaff();
  }, [fetchStaff]);

  const staffBrandSuffix = (member) => {
    if (!isTravel) return "";
    const brands = accessibleSubBrands(member).map(subBrandShortLabel);
    return brands.length ? ` (${brands.join(", ")})` : "";
  };

  const staffOptionLabel = (member) =>
    `${member.name || member.email}${staffBrandSuffix(member)}`;

  const assignableStaff = (lead) => {
    let rows = staff;
    if (isTravel && !isAdmin) {
      rows = rows.filter((s) => s.role !== "ADMIN");
    }
    if (!isTravel || !lead?.subBrand) return rows;
    return rows.filter(
      (s) =>
        accessibleSubBrands(s).includes(lead.subBrand) ||
        String(s.id) === String(lead.assignedToId),
    );
  };

  const serializeCampaignRules = useCallback((enabled, rules, savedRules = []) => {
    const savedById = new Map(savedRules.map((rule) => [rule.id, rule]));
    const completeRules = rules.flatMap((rule) => {
      const column = String(rule.column || "").trim();
      const value = String(rule.value || "").trim();
      const campaignId = Number(rule.campaignId);
      if (!column || !value || !(campaignId > 0)) {
        const saved = savedById.get(rule.id);
        return saved ? [{ ...saved, enabled: !!rule.enabled }] : [];
      }
      return [{ id: String(rule.id), enabled: !!rule.enabled, column, value, campaignId }];
    });
    return JSON.stringify({ enabled, rules: completeRules });
  }, []);

  const loadAutoCampaignRules = useCallback(async () => {
    if (!isGeneric || !canLeadRead || campaignEditsPending.current) return;
    const revision = campaignEditRevision.current;
    setAutoCampaignRulesLoading(true);
    try {
      const data = await fetchApi("/api/callified/auto-campaign-rules", { silent: true });
      if (revision !== campaignEditRevision.current) return;
      const enabled = !!data?.enabled;
      const rules = Array.isArray(data?.rules)
        ? data.rules.map((rule, index) => ({ ...rule, id: String(rule.id || `rule-${index}-${Date.now()}`) }))
        : [];
      setAutoCampaignRulesEnabled(enabled);
      setAutoCampaignRules(rules);
      setSavedCampaignPayload(serializeCampaignRules(enabled, rules));
    } catch {
      // Keep the last loaded rules if refresh fails.
    } finally {
      setAutoCampaignRulesLoading(false);
    }
  }, [isGeneric, canLeadRead, serializeCampaignRules]);

  const campaignPayload = serializeCampaignRules(
    autoCampaignRulesEnabled,
    autoCampaignRules,
    savedCampaignPayload ? JSON.parse(savedCampaignPayload).rules : [],
  );

  useEffect(() => {
    if (!isGeneric || !canLeadWrite || savedCampaignPayload === null || autoCampaignRulesSaving) return;
    if (campaignPayload === savedCampaignPayload) {
      campaignEditsPending.current = autoCampaignRules.some((rule) =>
        !rule.column || !String(rule.value || "").trim() || !Number(rule.campaignId),
      );
      return;
    }
    if (campaignSaveError?.payload === campaignPayload) return;
    const timer = setTimeout(async () => {
      setAutoCampaignRulesSaving(true);
      try {
        await fetchApi("/api/callified/auto-campaign-rules", {
          method: "PUT",
          silent: true,
          headers: { "Content-Type": "application/json" },
          body: campaignPayload,
        });
        setSavedCampaignPayload(campaignPayload);
        setCampaignSaveError(null);

      } catch (error) {
        setCampaignSaveError({ payload: campaignPayload, message: error?.body?.error || error?.message || "Unable to save campaign rules." });
      } finally {
        setAutoCampaignRulesSaving(false);
      }
    }, 650);
    return () => clearTimeout(timer);
  }, [isGeneric, canLeadWrite, savedCampaignPayload, campaignPayload, autoCampaignRulesSaving, campaignSaveError, autoCampaignRules]);

  const markCampaignEdit = () => {
    campaignEditRevision.current += 1;
    campaignEditsPending.current = true;
    setCampaignSaveError(null);
  };

  const saveLeadPickupLocation = async (lead, pickupStatus, locationId) => {
    if (!isGeneric) return;
    const selectedLocation = pickupLocationOptions.find(
      (location) => String(location.id) === String(locationId),
    );
    if (!selectedLocation) {
      notify.error("Select a pickup location.");
      return;
    }
    const pickupAddress = selectedLocation.address.trim();
    const contactId = Number(lead.id);
    setSavingPickupLocationId(contactId);
    try {
      const savedPickup = await fetchApi(
        `/api/pickup-plot-inventory/customer-pickups/${contactId}`,
        {
          method: "PUT",
          body: JSON.stringify({
            pickupAddress,
            sourceTranscriptId: pickupStatus?.sourceTranscriptId || null,
            sourceExcerpt: pickupStatus?.sourceExcerpt || null,
          }),
        },
      );
      const updatedAt = savedPickup?.updatedAt || new Date().toISOString();
      setPickupPlotStatusByContact((current) => {
        const next = new Map(current);
        const existing = next.get(contactId) || pickupStatus;
        next.set(
          contactId,
          existing
            ? { ...existing, pickupAddress }
            : {
                ...savedPickup,
                contactId,
                pickupAddress,
                status: savedPickup?.status || "PICKUP_LOCATION_CAPTURED",
                statusUpdatedAt: updatedAt,
                currentStage: "pickup",
                currentStatus:
                  savedPickup?.status || "PICKUP_LOCATION_CAPTURED",
                currentStatusUpdatedAt: updatedAt,
                contact: savedPickup?.contact || {
                  id: contactId,
                  name: lead.name,
                  phone: lead.phone,
                  email: lead.email,
                  company: lead.company,
                  status: lead.status,
                  interestedPlotArea: lead.interestedPlotArea,
                },
                workflow: {},
                workflowHistory: [],
              },
        );
        return next;
      });
      await loadPlotAssignmentInventory();
      notify.success("Pickup location updated.");
    } catch (error) {
      notify.error(
        error?.body?.error ||
          error?.message ||
          "Could not update the pickup location.",
      );
    } finally {
      setSavingPickupLocationId(null);
    }
  };

  const getPlotAssignmentCustomer = (contactId) =>
    plotAssignmentInventory.customers.find(
      (customer) => Number(customer.contact?.id) === Number(contactId),
    ) || null;
  const getAssignedPlotsForLead = (lead, pickupStatus) => {
    const customer = getPlotAssignmentCustomer(lead.id);
    if (customer) {
      if (Array.isArray(customer.assignedPlots)) {
        return customer.assignedPlots;
      }
      const assignedIds = new Set(
        (
          customer.customerAssignedPlotIds ||
          customer.assignedPlotIds ||
          []
        ).map(Number),
      );
      return plotAssignmentInventory.plots.filter((plot) =>
        assignedIds.has(Number(plot.id)),
      );
    }
    return Array.isArray(pickupStatus?.assignedPlots)
      ? pickupStatus.assignedPlots
      : pickupStatus?.assignedPlot
        ? [pickupStatus.assignedPlot]
        : [];
  };
  const availablePlotAssignmentOptions = plotAssignmentInventory.plots.filter(
    (plot) =>
      String(plot.availability || "")
        .trim()
        .toUpperCase() === "AVAILABLE" && String(plot.plotNumber || "").trim(),
  );
  const availablePlotAssignmentNames = [
    ...new Map(
      availablePlotAssignmentOptions.map((plot) => [
        String(plot.name || "")
          .trim()
          .toLowerCase(),
        String(plot.name || "").trim(),
      ]),
    ).values(),
  ].filter(Boolean);
  const assigningPlotCustomer = assigningPlotLead
    ? getPlotAssignmentCustomer(assigningPlotLead.id)
    : null;
  const alreadyAssignedPlotIds = new Set(
    (
      assigningPlotCustomer?.customerAssignedPlotIds ||
      assigningPlotCustomer?.assignedPlotIds ||
      []
    ).map(Number),
  );
  const assigningPlotOptions = availablePlotAssignmentOptions.filter(
    (plot) =>
      String(plot.name || "")
        .trim()
        .toLowerCase() === assigningPlotName.trim().toLowerCase(),
  );
  const getDefaultPlotAssignmentName = (leadId, inventory) => {
    const customer = inventory.customers.find(
      (item) => Number(item?.contact?.id ?? item?.contactId) === Number(leadId),
    );
    const assignedName = String(
      customer?.assignedPlots?.[0]?.name || "",
    ).trim();
    const availableNames = [
      ...new Map(
        inventory.plots
          .filter(
            (plot) =>
              String(plot.availability || "")
                .trim()
                .toUpperCase() === "AVAILABLE" &&
              String(plot.plotNumber || "").trim(),
          )
          .map((plot) => [
            String(plot.name || "")
              .trim()
              .toLowerCase(),
            String(plot.name || "").trim(),
          ]),
      ).values(),
    ].filter(Boolean);
    return availableNames.some(
      (name) => name.toLowerCase() === assignedName.toLowerCase(),
    )
      ? assignedName
      : availableNames[0] || "";
  };
  const openLeadPlotAssignment = async (lead) => {
    if (
      isTransportWorkflowLocked(pickupPlotStatusByContact.get(Number(lead.id)))
    ) {
      notify.info(
        "Plot assignments cannot be changed after transport has started.",
      );
      return;
    }
    setAssigningPlotLead(lead);
    setAssigningPlotName(
      getDefaultPlotAssignmentName(lead.id, plotAssignmentInventory),
    );
    setAssigningPlotIds([]);
    const latestInventory = await loadPlotAssignmentInventory();
    setAssigningPlotName(
      getDefaultPlotAssignmentName(lead.id, latestInventory),
    );
  };
  const closeLeadPlotAssignment = () => {
    if (assigningPlots) return;
    setAssigningPlotLead(null);
    setAssigningPlotName("");
    setAssigningPlotIds([]);
  };
  const replacementPlotCustomer = changingPlotAssignment
    ? getPlotAssignmentCustomer(changingPlotAssignment.lead.id)
    : null;
  const replacementAssignedPlotIds = new Set(
    (
      replacementPlotCustomer?.customerAssignedPlotIds ||
      replacementPlotCustomer?.assignedPlotIds ||
      []
    ).map(Number),
  );
  const editingLeadPlotNameOptions = [
    ...new Map(
      [
        ...(changingPlotAssignment?.plots || []),
        ...(plotAssignmentInventory.plots || []),
      ].map((plot) => [
        String(plot.name || "")
          .trim()
          .toLowerCase(),
        String(plot.name || "").trim(),
      ]),
    ).values(),
  ].filter(Boolean);
  const replacementPlotOptions = changingPlotAssignment
    ? [
        ...new Map(
          (plotAssignmentInventory.plots || [])
            .filter(
              (plot) =>
                plot?.id &&
                !replacementAssignedPlotIds.has(Number(plot.id)) &&
                String(plot.name || "")
                  .trim()
                  .toLowerCase() === editingLeadPlotName.trim().toLowerCase(),
            )
            .map((plot) => [
              `${String(plot.name || "")
                .trim()
                .toLowerCase()}::${String(plot.plotNumber || "")
                .trim()
                .toLowerCase()}`,
              plot,
            ]),
        ).values(),
      ].sort((left, right) =>
        String(left.plotNumber || "").localeCompare(
          String(right.plotNumber || ""),
          undefined,
          { numeric: true, sensitivity: "base" },
        ),
      )
    : [];
  const replacementPlotChoices = replacementPlotOptions.map((plot) => {
    return {
      plot,
      canSelect:
        String(plot.availability || "")
          .trim()
          .toUpperCase() === "AVAILABLE",
    };
  });
  const editingLeadAssignedPlotIds = (changingPlotAssignment?.plots || [])
    .filter(
      (plot) =>
        String(plot.name || "")
          .trim()
          .toLowerCase() === editingLeadPlotName.trim().toLowerCase(),
    )
    .map((plot) => Number(plot.id));
  const editingLeadComparisonIds =
    editingLeadPlotName.trim().toLowerCase() !==
    originalEditingLeadPlotName.trim().toLowerCase()
      ? (changingPlotAssignment?.plots || []).map((plot) => Number(plot.id))
      : editingLeadAssignedPlotIds;
  const hasLeadPlotChanges =
    editingLeadComparisonIds.length !== leadReplacementPlotIds.length ||
    editingLeadComparisonIds.some((id) => !leadReplacementPlotIds.includes(id));
  const openLeadPlotReplacement = async () => {
    const viewState = viewingLeadPlots;
    if (isTransportWorkflowLocked(viewState.pickupStatus)) {
      notify.info(
        "Plot assignments cannot be changed after transport has started.",
      );
      return;
    }
    setViewingLeadPlots(null);
    setChangingPlotAssignment(viewState);
    const firstEditablePlot = viewState.plots.find(
      (plot) =>
        plot.id &&
        !isPurchasedCustomerPlot(
          plot,
          viewState.customer,
          viewState.pickupStatus,
        ),
    );
    const firstPlotName = String(
      firstEditablePlot?.name || viewState.plots[0]?.name || "",
    ).trim();
    setEditingLeadPlotName(firstPlotName);
    setOriginalEditingLeadPlotName(firstPlotName);
    setLeadReplacementPlotIds(
      viewState.plots
        .filter(
          (plot) =>
            String(plot.name || "")
              .trim()
              .toLowerCase() === firstPlotName.toLowerCase(),
        )
        .map((plot) => Number(plot.id)),
    );
    await loadPlotAssignmentInventory();
  };
  const closeLeadPlotReplacement = () => {
    if (changingPlotNumber) return;
    setChangingPlotAssignment(null);
    setEditingLeadPlotName("");
    setOriginalEditingLeadPlotName("");
    setLeadReplacementPlotIds([]);
  };
  const toggleLeadReplacementPlot = (plotId, checked) => {
    const numericId = Number(plotId);
    setLeadReplacementPlotIds((current) =>
      checked
        ? [...current, numericId]
        : current.filter((id) => id !== numericId),
    );
  };
  const replaceLeadPlot = async (event) => {
    event.preventDefault();
    const allAssignedPlots = changingPlotAssignment?.plots || [];
    const changingPlotType =
      editingLeadPlotName.trim().toLowerCase() !==
      originalEditingLeadPlotName.trim().toLowerCase();
    const selectedTypeAssignedPlots = allAssignedPlots.filter(
      (plot) =>
        String(plot.name || "")
          .trim()
          .toLowerCase() === editingLeadPlotName.trim().toLowerCase(),
    );
    const assignedIds = selectedTypeAssignedPlots.map((plot) =>
      Number(plot.id),
    );
    const additionalPlots = replacementPlotChoices
      .filter(
        ({ plot }) =>
          leadReplacementPlotIds.includes(Number(plot.id)) &&
          !assignedIds.includes(Number(plot.id)),
      )
      .map(({ plot }) => plot);
    const removedPlots = (
      changingPlotType ? allAssignedPlots : selectedTypeAssignedPlots
    ).filter((plot) => !leadReplacementPlotIds.includes(Number(plot.id)));
    if (
      !changingPlotAssignment?.lead?.id ||
      (!additionalPlots.length && !removedPlots.length)
    )
      return;
    const addedNumbers = additionalPlots
      .map((plot) => `Plot ${plot.plotNumber || "number unavailable"}`)
      .join(", ");
    const removedNumbers = removedPlots
      .map((plot) => `Plot ${plot.plotNumber || "number unavailable"}`)
      .join(", ");
    const confirmed = await notify.confirm({
      title: "Confirm plot assignments",
      message: `Are you sure you want to update ${changingPlotAssignment.lead.name || "this lead"}'s ${editingLeadPlotName} plots?${addedNumbers ? ` Assign ${addedNumbers}.` : ""}${removedNumbers ? ` Deselect ${removedNumbers}.` : ""}`,
      confirmText: "Save changes",
      cancelText: "Edit",
    });
    if (!confirmed) return;
    setChangingPlotNumber(true);
    try {
      for (const plot of removedPlots) {
        await fetchApi(
          `/api/pickup-plot-inventory/customer-pickups/${changingPlotAssignment.lead.id}/plots/${plot.id}`,
          { method: "DELETE" },
        );
      }
      const plotsBySite = new Map();
      additionalPlots.forEach((plot) => {
        const key = String(plot.name || "")
          .trim()
          .toLowerCase();
        plotsBySite.set(key, [
          ...(plotsBySite.get(key) || []),
          Number(plot.id),
        ]);
      });
      for (const plotSiteIds of plotsBySite.values()) {
        await fetchApi(
          `/api/pickup-plot-inventory/customer-pickups/${changingPlotAssignment.lead.id}/plots`,
          {
            method: "POST",
            body: JSON.stringify({ plotSiteIds }),
          },
        );
      }
      notify.success("Plot assignments updated.");
      setChangingPlotAssignment(null);
      setEditingLeadPlotName("");
      setOriginalEditingLeadPlotName("");
      setLeadReplacementPlotIds([]);
      await loadPlotAssignmentInventory();
    } catch (error) {
      notify.error(
        error?.body?.error ||
          error?.message ||
          "Could not assign the selected plots.",
      );
    } finally {
      setChangingPlotNumber(false);
    }
  };
  const assignLeadPlots = async (event) => {
    event.preventDefault();
    if (!assigningPlotLead?.id || !assigningPlotIds.length) return;
    setAssigningPlots(true);
    try {
      await fetchApi(
        `/api/pickup-plot-inventory/customer-pickups/${assigningPlotLead.id}/plots`,
        {
          method: "POST",
          body: JSON.stringify({ plotSiteIds: assigningPlotIds }),
        },
      );
      notify.success(
        `${assigningPlotIds.length} plot${assigningPlotIds.length === 1 ? "" : "s"} assigned.`,
      );
      setAssigningPlotLead(null);
      setAssigningPlotName("");
      setAssigningPlotIds([]);
      await loadPlotAssignmentInventory();
    } catch (error) {
      notify.error(error?.message || "Could not assign the selected plots.");
    } finally {
      setAssigningPlots(false);
    }
  };

  // Manual refresh updates the full leads workspace.
  const refreshLeads = async (background) => {
    if (isGeneric && callifiedConfigured && canLeadUpdate) {
      await fetchApi("/api/callified/leads/sync-call-statuses", {
        method: "POST",
        silent: true,
      }).catch((error) =>
        console.error("[leads] call-status sync failed:", error?.message),
      );
    }
    const [freshLeads, , , , freshCustomFields] = await Promise.all([
      fetchLeadsRef.current({ background, reportRefreshFailure: true }),
      fetchStaff(),
      loadCallifiedCampaigns(),
      loadAutoCampaignRules(),
      supportsLeadCustomFields
        ? fetchApi("/api/lead-custom-fields", { silent: true }).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (Array.isArray(freshCustomFields)) {
      setCustomFieldDefs(freshCustomFields);
      setVisibleColumns((current) => {
        if (!Array.isArray(current)) return current;
        const existing = new Set(current);
        const knownFields = new Set(customFieldDefs.map(field => field.fieldKey));
        const additions = freshCustomFields
          .filter(field => !knownFields.has(field.fieldKey))
          .map((field) => `cf_${field.fieldKey}`)
          .filter((key) => !existing.has(key));
        return additions.length ? [...current, ...additions] : current;
      });
    }
    if (!isGeneric || !callifiedConfigured || !freshLeads?.length) return;
    try {
      const visibleIds = freshLeads.map((lead) => lead.id).slice(0, 100);
      const response = await fetchApi(
        `/api/callified/leads/call-summary?contactIds=${visibleIds.join(",")}`,
        { silent: true },
      );
      const summaries = response?.summaries || {};
      setCallifiedSummaries(summaries);
      if (canLeadUpdate) {
        const called = freshLeads.filter((lead) =>
          (summaries[lead.id]?.callCount || 0) > 0 ||
          normalizeCallStatus(lead.callifiedLeadStatus) === CALL_STATUS.CONNECTED,
        );
        await classifyVisibleLeadsRef.current?.(called, { force: true, silent: true, summaries });
      }
    } catch (error) {
      console.error("[leads] Callified classify refresh failed:", error?.message);
    }
  };

  // Automatic refresh is limited to the Callified Status column. Other lead
  // fields and auxiliary table data remain untouched until a manual refresh.
  const refreshCallifiedStatuses = async () => {
    if (isGeneric && callifiedConfigured && canLeadUpdate) {
      await fetchApi("/api/callified/leads/sync-call-statuses", {
        method: "POST",
        silent: true,
      }).catch((error) => console.error("[leads] call-status sync failed:", error?.message));
    }

    const freshLeads = await fetchLeadsRef.current({
      background: true,
      reportRefreshFailure: true,
      callifiedStatusOnly: true,
    });
    if (!isGeneric || !callifiedConfigured || !canLeadUpdate || !freshLeads?.length) return;

    try {
      const visibleIds = freshLeads.map((lead) => lead.id).slice(0, 100);
      const response = await fetchApi(
        `/api/callified/leads/call-summary?contactIds=${visibleIds.join(",")}`,
        { silent: true },
      );
      const summaries = response?.summaries || {};
      const called = freshLeads.filter((lead) =>
        (summaries[lead.id]?.callCount || 0) > 0 ||
        normalizeCallStatus(lead.callifiedLeadStatus) === CALL_STATUS.CONNECTED,
      );
      await classifyVisibleLeadsRef.current?.(called, {
        force: true,
        silent: true,
        summaries,
        statusOnly: true,
      });
    } catch (error) {
      console.error("[leads] Callified status refresh failed:", error?.message);
    }
  };

  fetchLeadsRef.current = fetchLeads;
  const callifiedCallInProgress = callQueueActive || leads.some((lead) =>
    normalizeCallStatus(lead.callifiedLeadStatus) === CALL_STATUS.CONNECTED,
  );
  refreshLeadsRef.current = {
    run: (background) => {
      if (!refreshInFlight.current) {
        refreshInFlight.current = refreshLeads(background).finally(() => {
          refreshInFlight.current = null;
        });
      }
      return refreshInFlight.current;
    },
  };
  refreshCallifiedStatusRef.current = {
    run: () => {
      if (!callifiedStatusRefreshInFlight.current) {
        callifiedStatusRefreshInFlight.current = refreshCallifiedStatuses().finally(() => {
          callifiedStatusRefreshInFlight.current = null;
        });
      }
      return callifiedStatusRefreshInFlight.current;
    },
    delay: callifiedCallInProgress ? 5_000 : 20_000,
  };

  const refreshAll = async () => {
    try {
      await refreshLeadsRef.current.run(false);
      notify.success("Refreshed");
    } catch (error) {
      notify.error(error?.message || "Failed to refresh leads");
    }
  };

  useEffect(() => {
    if (!isGeneric || !canLeadRead || !savedAutoRefreshEnabled) return undefined;
    let cancelled = false;
    let refreshing = false;
    let timer;

    const schedule = () => {
      if (!cancelled) timer = window.setTimeout(tick, refreshCallifiedStatusRef.current.delay);
    };
    const tick = async () => {
      if (cancelled || refreshing) return;
      if (document.visibilityState !== "visible") {
        schedule();
        return;
      }
      refreshing = true;
      try {
        await refreshCallifiedStatusRef.current.run();
      } catch (error) {
        console.error("[leads] automatic refresh failed:", error?.message);
      } finally {
        refreshing = false;
        schedule();
      }
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      void tick();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [isGeneric, canLeadRead, savedAutoRefreshEnabled, callifiedCallInProgress]);

  // Backfill assignment for qualified leads that slipped through without an owner.
  // Handles existing leads created before auto-assignment, transient backend
  // failures, or leads that became qualified outside the normal classify flow.
  const ensureQualifiedLeadsAssigned = async (leadRows) => {
    if (!isGeneric || !Array.isArray(leadRows) || leadRows.length === 0) return;
    const qualifiedUnassigned = leadRows.filter(
      (l) =>
        l?.id &&
        normalizeCallStatus(l.callifiedLeadStatus) === CALL_STATUS.QUALIFIED &&
        !l.assignedToId,
    );
    if (qualifiedUnassigned.length === 0) return;
    try {
      const ids = qualifiedUnassigned.map((l) => l.id);
      await fetchApi("/api/callified/leads/ensure-assigned", {
        method: "POST",
        body: JSON.stringify({ contactIds: ids }),
      });
      await fetchLeads({ background: true });
    } catch (e) {
      console.error("[leads] ensureQualifiedLeadsAssigned failed:", e?.message);
    }
  };

  // Classify visible generic-CRM leads. In normal (non-force) mode it only
  // touches leads with no status yet. In force mode it re-classifies leads
  // that have a Callified campaign assigned or any existing status, so refresh
  // and post-call flows pick up the latest transcript/score.
  const classifyVisibleLeads = async (leadRows, options = {}) => {
    if (!isGeneric || !callifiedConfigured || !Array.isArray(leadRows)) return;
    const {
      force = false,
      silent = false,
      summaries = callifiedSummaries,
      statusOnly = false,
    } = options;
    const candidates = leadRows.filter((l) => {
      if (!l?.id) return false;
      if (l.callifiedLeadStatusSource === "manual" && l.callifiedLeadStatusReason !== "Manual call in progress.") return false;
      if (force) {
        // Re-classify leads that have a campaign, have any prior status, or
        // have at least one Callified call recorded.
        return (
          Boolean(l.callifiedCampaignId) ||
          Boolean(l.callifiedLeadStatus) ||
          (summaries[l.id]?.callCount || 0) > 0
        );
      }
      return !l.callifiedLeadStatus;
    });
    if (candidates.length === 0) return;
    if (!silent) setClassifyingLeads((current) => new Set([...current, ...candidates.map((lead) => lead.id)]));
    try {
      // Classify one lead at a time. Bulk dials can produce hundreds of completed
      // calls; firing that many classify requests in parallel hammers the backend
      // and can hit rate limits. Sequential keeps it predictable and safe.
      const resultById = new Map();
      for (const lead of candidates) {
        try {
          const r = await fetchApi(`/api/callified/leads/${lead.id}/classify`, {
            method: "POST",
            silent,
          });
          if (r?.id) resultById.set(r.id, r);
        } catch (e) {
          console.error(`[leads] classify ${lead.id} failed:`, e?.message);
        }
      }
      // Merge classification results into the matching table fields. Automatic
      // polling updates only Callified status; the manual refresh path can also
      // refresh the assigned owner.
      if (resultById.size > 0) {
        setLeads((prev) =>
          prev.map((l) => {
            const r = resultById.get(l.id);
            if (!r) return l;
            const updated = mergeCallifiedStatusFields(l, {
              ...r,
              callifiedLeadStatusReason:
                r.reason ?? r.callifiedLeadStatusReason,
            });
            return statusOnly
              ? updated
              : {
                  ...updated,
                  assignedToId: r.assignedToId ?? l.assignedToId,
                  assignedTo: r.assignedTo ?? l.assignedTo,
                };
          }),
        );
        setPreviewLead((current) => {
          const r = current ? resultById.get(current.id) : null;
          return r
            ? mergeCallifiedStatusFields(current, {
                ...r,
                callifiedLeadStatusReason:
                  r.reason ?? r.callifiedLeadStatusReason,
              })
            : current;
        });
      }
      if (!statusOnly) {
        await fetchLeads({ background: true });
        // The score/call-count badges read from a separate summary cache; refresh
        // that cache so the Callified Score column updates without a reload.
        const ids = candidates.map((l) => l.id);
        try {
          const d = await fetchApi(
            `/api/callified/leads/call-summary?contactIds=${ids.join(",")}`,
          );
          setCallifiedSummaries((prev) => ({
            ...(prev || {}),
            ...(d?.summaries || {}),
          }));
        } catch (e) {
          console.error("[leads] summary refresh failed:", e?.message);
        }
      }
    } finally {
      if (!silent) setClassifyingLeads((prev) => {
        const updated = new Set(prev);
        candidates.forEach((l) => updated.delete(l.id));
        return updated;
      });
    }
  };
  classifyVisibleLeadsRef.current = classifyVisibleLeads;

  useEffect(() => {
    fetchLeads().then((rows) => {
      if (isGeneric && Array.isArray(rows) && rows.length > 0) {
        ensureQualifiedLeadsAssigned(rows);
      }
    });
    loadLeadTagCatalog();
    if (isTravel) {
      fetchApi("/api/deals?limit=500", { silent: true })
        .then((data) => {
          const map = {};
          const rows = Array.isArray(data) ? data : [];
          for (const d of rows) {
            if (d.contactId) {
              if (!map[d.contactId]) map[d.contactId] = [];
              map[d.contactId].push(d);
            }
          }
          setDealsByContact(map);
        })
        .catch(() => setDealsByContact({}));
      // Booking value from itineraries  show what the customer has actually paid.
      // Priority: advancePaidAmount (actual cash received) when it's recorded and > 0.
      // Fallback: totalAmount for committed statuses (accepted/advance_paid/fully_paid)
      // so that legacy itineraries without advancePaidAmount still show their value.
      fetchApi("/api/travel/itineraries?limit=200", { silent: true })
        .then((res) => {
          const rows = Array.isArray(res?.itineraries)
            ? res.itineraries
            : Array.isArray(res)
              ? res
              : [];
          const COMMITTED = new Set(["accepted", "advance_paid", "fully_paid"]);
          const map = {};
          for (const it of rows) {
            if (it?.contactId == null) continue;
            const cur = it.currency || "INR";
            const advancePaid = Number(it.advancePaidAmount || 0);
            // If advance payment is recorded, always show it (covers partial-paid leads
            // whose itinerary status hasn't been flipped yet).
            // Otherwise fall back to totalAmount for committed itineraries.
            const amt =
              advancePaid > 0
                ? advancePaid
                : COMMITTED.has(it.status)
                  ? Number(it.totalAmount)
                  : 0;
            if (!Number.isFinite(amt) || amt <= 0) continue;
            if (!map[it.contactId])
              map[it.contactId] = { value: 0, currency: cur };
            map[it.contactId].value += amt;
          }
          setBookingValueByContact(map);
        })
        .catch(() => setBookingValueByContact({}));
      // Fetch TMC paid instalment totals keyed by parent email  covers leads
      // whose parent contact has no Itinerary row (common for TMC school trips).
      fetchApi("/api/travel/trip-billing/paid-by-contact", { silent: true })
        .then((res) => setTmcPaidByEmail(res?.byEmail || {}))
        .catch(() => setTmcPaidByEmail({}));
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Wait for the effective permission set before reading the optional
  // Callified rules. This prevents a transient 403 while permissions load and
  // avoids probing the endpoint for read-only users without leads.read.
  useEffect(() => {
    loadAutoCampaignRules();
  }, [loadAutoCampaignRules]);

  // Refetch (server-side) whenever the FilterPanel's filter set changes.
  // Skips the very first render — the mount effect above already fetched
  // once with the (empty) initial advancedFilters.
  const isFirstFiltersRender = useRef(true);
  useEffect(() => {
    if (isFirstFiltersRender.current) {
      isFirstFiltersRender.current = false;
      return;
    }
    fetchLeads();
  }, [advancedFilters]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generic CRM page changes fetch only the requested API page. The
  // first page is loaded by the existing mount effect, so skip the initial
  // state observation to avoid a second page-1 request.
  useEffect(() => {
    if (!isGeneric) return;
    if (!genericPageEffectInitializedRef.current) {
      genericPageEffectInitializedRef.current = true;
      return;
    }
    fetchLeads({ background: true });
  }, [isGeneric, leadsPage, genericLeadsPageSize]); // eslint-disable-line react-hooks/exhaustive-deps

  // Generic CRM search, fixed filters, advanced filters and supported sorts
  // all operate on the complete server-side dataset. Reset to page one when
  // any query input changes; if already on page one, issue the request here.
  // When the page changes, the page effect above owns the request so the same
  // query is never sent twice.
  useEffect(() => {
    if (!isGeneric) return undefined;
    if (!genericQueryEffectInitializedRef.current) {
      genericQueryEffectInitializedRef.current = true;
      return undefined;
    }
    const timer = setTimeout(() => {
      if (leadsPage !== 0) {
        setLeadsPage(0);
      } else {
        fetchLeads({ background: true, pageOverride: 1 });
      }
    }, 250);
    return () => clearTimeout(timer);
  // The page effect owns pagination, and this effect owns query changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isGeneric,
    leadFiltersQuery,
    sortConfig.key,
    sortConfig.direction,
  ]);

  // #600  load wellness service catalogue + clinic locations only when the
  // current tenant is the wellness vertical. Avoids 401 / empty-response
  // chatter from the generic tenant hitting wellness-only endpoints.
  useEffect(() => {
    if (!isWellness) return;
    fetchApi("/api/wellness/services", { silent: true })
      .then((d) => setServices(Array.isArray(d) ? d : d?.services || []))
      .catch(() => setServices([]));
    fetchApi("/api/wellness/locations", { silent: true })
      .then((d) => setLocations(Array.isArray(d) ? d : d?.locations || []))
      .catch(() => setLocations([]));
  }, [isWellness]);

  // Generic + Travel tenant-scoped Lead custom fields (Settings > Lead Fields).
  // Skipped for Wellness tenants.
  useEffect(() => {
    if (!supportsLeadCustomFields) return;
    fetchApi("/api/lead-custom-fields", { silent: true })
      .then((d) => setCustomFieldDefs(Array.isArray(d) ? d : []))
      .catch(() => setCustomFieldDefs([]));
  }, [supportsLeadCustomFields]);

  // Check whether Callified AI calling is configured for this tenant (generic only).
  useEffect(() => {
    if (!isGeneric) {
      setCallifiedConfigured(false);
      return;
    }
    // Admins already have access to this endpoint; retain the existing
    // request shape for them. Non-admin Leads users may legitimately lack
    // the separate Callified integration permission, so that probe must not
    // create a misleading global permission toast.
    if (!canLeadRead) {
      setCallifiedConfigured(false);
      return;
    }
    fetchApi("/api/callified/status", { silent: true })
      .then(async (d) => {
        if (typeof d?.isActive === "boolean") {
          setCallifiedConfigured(d.isActive);
          return;
        }
        // Keep compatibility with older tenants/backends that expose the
        // integration status through the settings route. The status endpoint
        // is preferred because it only needs leads.read; this fallback keeps
        // the Leads surface usable during a rolling backend deployment.
        const legacy = await fetchApi("/api/integrations/callified/config", { silent: true });
        setCallifiedConfigured(!!legacy?.isActive);
      })
      .catch(async () => {
        try {
          const legacy = await fetchApi("/api/integrations/callified/config", { silent: true });
          setCallifiedConfigured(!!legacy?.isActive);
        } catch {
          setCallifiedConfigured(false);
        }
      });
  }, [isGeneric, canLeadRead]);

  // Load Callified campaigns for campaign assignment + bulk dial (generic only).
  const loadCallifiedCampaigns = useCallback(async () => {
    if (!isGeneric || !callifiedConfigured || !canLeadWrite) return;
    try {
      const d = await fetchApi("/api/callified/campaigns/with-lead-counts", { silent: true });
      const list = Array.isArray(d?.campaigns) ? d.campaigns : [];
      setCallifiedCampaigns(list);
    } catch {
      setCallifiedCampaigns([]);
    }
  }, [isGeneric, callifiedConfigured, canLeadWrite]);

  useEffect(() => {
    loadCallifiedCampaigns();
  }, [loadCallifiedCampaigns]);

  // Generic CRM Leads page — load auto-dial new leads tenant setting.
  const loadAutoDialNewLeadsSetting = useCallback(async () => {
    if (!isGeneric) return;
    try {
      const d = await fetchApi(
        "/api/tenant-settings/feature.callified.auto_dial_new_leads.enabled",
      );
      setAutoDialNewLeadsEnabled(String(d?.value).toLowerCase() !== "false");
    } catch (_e) {
      setAutoDialNewLeadsEnabled(true);
    }
  }, [isGeneric]);

  // Generic CRM Leads page — load DNP retry tenant settings.
  const loadDnpRetrySettings = useCallback(async () => {
    if (!isGeneric) return;
    setDnpSettingsLoading(true);
    try {
      const [
        enabledRes,
        maxRes,
        intervalRes,
        modeRes,
        dayRes,
        timeRes,
      ] = await Promise.all([
        fetchApi("/api/tenant-settings/feature.callified.dnp_retry.enabled"),
        fetchApi(
          "/api/tenant-settings/feature.callified.dnp_retry.max_retries",
        ),
        fetchApi(
          "/api/tenant-settings/feature.callified.dnp_retry.interval_minutes",
        ),
        fetchApi("/api/tenant-settings/feature.callified.dnp_retry.mode"),
        fetchApi(
          "/api/tenant-settings/feature.callified.dnp_retry.day_interval",
        ),
        fetchApi("/api/tenant-settings/feature.callified.dnp_retry.time_local"),
      ]);
      setDnpRetryEnabled(String(enabledRes?.value).toLowerCase() !== "false");
      setDnpMaxRetries(Number(maxRes?.value) || 3);
      setDnpIntervalMinutes(Number(intervalRes?.value) || 60);
      setDnpRetryMode(modeRes?.value === "scheduled" ? "scheduled" : "delay");
      setDnpDayInterval(Number(dayRes?.value) || 1);
      setDnpTimeLocal(String(timeRes?.value || "10:00"));
    } catch (_e) {
      setDnpRetryEnabled(true);
      setDnpMaxRetries(3);
      setDnpIntervalMinutes(60);
      setDnpRetryMode("delay");
      setDnpDayInterval(1);
      setDnpTimeLocal("10:00");
    } finally {
      setDnpSettingsLoading(false);
    }
  }, [isGeneric]);

  const loadAutoRefreshSetting = useCallback(async () => {
    if (!isGeneric) return;
    try {
      const d = await fetchApi(
        "/api/tenant-settings/feature.callified.auto_refresh.enabled",
      );
      const enabled = String(d?.value).toLowerCase() !== "false";
      setAutoRefreshEnabled(enabled);
      setSavedAutoRefreshEnabled(enabled);
    } catch (_e) {
      setAutoRefreshEnabled(true);
      setSavedAutoRefreshEnabled(true);
    }
  }, [isGeneric]);

  const saveDnpRetryEnabled = async (next) => {
    setDnpRetryEnabled(Boolean(next));
  };

  const saveDnpMaxRetries = async (next) => {
    const value = Math.max(1, Math.min(Number(next) || 3, 10));
    setDnpMaxRetries(value);
  };

  const saveDnpIntervalMinutes = async (next) => {
    const value = Math.max(5, Math.min(Number(next) || 60, 30 * 24 * 60));
    setDnpIntervalMinutes(value);
  };

  // Generic CRM Leads page — auto-dial new leads toggle.
  const saveDnpScheduleSetting = async (part, key, rawValue) => {
    void key;
    if (part === "mode")
      setDnpRetryMode(rawValue === "scheduled" ? "scheduled" : "delay");
    if (part === "dayInterval")
      setDnpDayInterval(Math.max(1, Math.min(Number(rawValue) || 1, 30)));
    if (part === "timeLocal") setDnpTimeLocal(String(rawValue || "10:00"));
  };
  const loadPendingRetrySettings = useCallback(async () => {
    if (!isGeneric) return;
    setPendingSettingsLoading(true);
    try {
      const [enabledRes, maxRes, intervalRes, modeRes, dayRes, timeRes] =
        await Promise.all([
          fetchApi(
            "/api/tenant-settings/feature.callified.pending_retry.enabled",
          ),
          fetchApi(
            "/api/tenant-settings/feature.callified.pending_retry.max_retries",
          ),
          fetchApi(
            "/api/tenant-settings/feature.callified.pending_retry.interval_minutes",
          ),
          fetchApi("/api/tenant-settings/feature.callified.pending_retry.mode"),
          fetchApi(
            "/api/tenant-settings/feature.callified.pending_retry.day_interval",
          ),
          fetchApi(
            "/api/tenant-settings/feature.callified.pending_retry.time_local",
          ),
        ]);
      const enabled = String(enabledRes?.value).toLowerCase() !== "false";
      setPendingRetryEnabled(enabled);
      setSavedPendingRetryEnabled(enabled);
      setPendingMaxRetries(Number(maxRes?.value) || 3);
      setPendingIntervalMinutes(Number(intervalRes?.value) || 60);
      setPendingRetryMode(
        modeRes?.value === "scheduled" ? "scheduled" : "delay",
      );
      setPendingDayInterval(Number(dayRes?.value) || 1);
      setPendingTimeLocal(String(timeRes?.value || "10:00"));
    } catch (_e) {
      setPendingRetryEnabled(true);
      setSavedPendingRetryEnabled(true);
      setPendingMaxRetries(3);
      setPendingIntervalMinutes(60);
      setPendingRetryMode("delay");
      setPendingDayInterval(1);
      setPendingTimeLocal("10:00");
    } finally {
      setPendingSettingsLoading(false);
    }
  }, [isGeneric]);

  const savePendingSetting = async (part, key, rawValue) => {
    void key;
    let value = rawValue;
    if (part === "maxRetries")
      value = Math.max(1, Math.min(Number(rawValue) || 3, 10));
    if (part === "interval")
      value = Math.max(5, Math.min(Number(rawValue) || 60, 30 * 24 * 60));
    if (part === "enabled") setPendingRetryEnabled(Boolean(value));
    if (part === "maxRetries") setPendingMaxRetries(Number(value) || 3);
    if (part === "interval") setPendingIntervalMinutes(Number(value) || 60);
    if (part === "mode")
      setPendingRetryMode(value === "scheduled" ? "scheduled" : "delay");
    if (part === "dayInterval")
      setPendingDayInterval(Math.max(1, Math.min(Number(value) || 1, 30)));
    if (part === "timeLocal") setPendingTimeLocal(String(value || "10:00"));
  };

  const saveAutoDialNewLeadsEnabled = async (next) => {
    setAutoDialNewLeadsEnabled(Boolean(next));
  };

  const saveAutoRefreshEnabled = async (next) => {
    setAutoRefreshEnabled(Boolean(next));
  };

  // Generic CRM Leads page — qualified lead auto-assignment settings.
  const loadAssignStaffSettings = useCallback(async () => {
    if (!isGeneric) return;
    setAssignSettingsLoading(true);
    try {
      const [enabledRes, logicRes, leadsPerUserRes] = await Promise.all([
        fetchApi("/api/tenant-settings/feature.callified.assign_staff.enabled"),
        fetchApi("/api/tenant-settings/feature.callified.assign_staff.logic"),
        fetchApi(
          "/api/tenant-settings/feature.callified.assign_staff.leads_per_user",
        ),
      ]);
      setAssignStaffEnabled(
        String(enabledRes?.value).toLowerCase() !== "false",
      );
      const logic = ["round_robin", "random"].includes(
        String(logicRes?.value).toLowerCase(),
      )
        ? String(logicRes?.value).toLowerCase()
        : "round_robin";
      setAssignStaffLogic(logic);
      const parsedLeads = Number(leadsPerUserRes?.value);
      setAssignStaffLeadsPerUser(
        Number.isFinite(parsedLeads) ? parsedLeads : 1,
      );
    } catch (_e) {
      setAssignStaffEnabled(true);
      setAssignStaffLogic("round_robin");
      setAssignStaffLeadsPerUser(1);
    } finally {
      setAssignSettingsLoading(false);
    }
  }, [isGeneric]);

  const saveAssignStaffEnabled = async (next) => {
    setAssignStaffEnabled(Boolean(next));
  };

  const saveAssignStaffLogic = async (next) => {
    const value = ["round_robin", "random"].includes(String(next).toLowerCase())
      ? String(next).toLowerCase()
      : "round_robin";
    setAssignStaffLogic(value);
  };

  const saveAssignStaffLeadsPerUser = async (next) => {
    const value = Math.max(1, Math.min(Number(next) || 1, 50));
    setAssignStaffLeadsPerUser(value);
  };

  // Generic CRM Leads page — load all call settings in one place.
  const loadCallSettings = useCallback(async () => {
    await Promise.all([
      loadAutoDialNewLeadsSetting(),
      loadAutoRefreshSetting(),
      loadDnpRetrySettings(),
      loadPendingRetrySettings(),
      loadAssignStaffSettings(),
    ]);
  }, [
    loadAutoDialNewLeadsSetting,
    loadAutoRefreshSetting,
    loadDnpRetrySettings,
    loadPendingRetrySettings,
    loadAssignStaffSettings,
  ]);

  const closeCallSettings = useCallback(() => {
    if (callSettingsSaving) { closeAfterAutomationSaveRef.current = true; return; }
    if (automationDirtyRef.current) { void automationSaveRef.current?.({ close: true }); return; }
    setAiSettingsOpen(false);
    // Discard unsaved draft values and restore the last server state.
    loadCallSettings();
  }, [callSettingsSaving, loadCallSettings]);

  const saveAllCallSettings = async ({ close = true, quiet = false } = {}) => {
    if (!canManageCallSettings || callSettingsSaving) return;
    const normalized = {
      dnpMaxRetries: Math.max(1, Math.min(Number(dnpMaxRetries) || 3, 10)),
      dnpIntervalMinutes: Math.max(
        5,
        Math.min(Number(dnpIntervalMinutes) || 60, 30 * 24 * 60),
      ),
      dnpDayInterval: Math.max(1, Math.min(Number(dnpDayInterval) || 1, 30)),
      pendingMaxRetries: Math.max(
        1,
        Math.min(Number(pendingMaxRetries) || 3, 10),
      ),
      pendingIntervalMinutes: Math.max(
        5,
        Math.min(Number(pendingIntervalMinutes) || 60, 30 * 24 * 60),
      ),
      pendingDayInterval: Math.max(
        1,
        Math.min(Number(pendingDayInterval) || 1, 30),
      ),
      assignStaffLeadsPerUser: Math.max(
        1,
        Math.min(Number(assignStaffLeadsPerUser) || 1, 50),
      ),
    };
    const settings = [
      [
        "feature.callified.auto_dial_new_leads.enabled",
        autoDialNewLeadsEnabled,
      ],
      ["feature.callified.auto_refresh.enabled", autoRefreshEnabled],
      ["feature.callified.dnp_retry.enabled", dnpRetryEnabled],
      ["feature.callified.dnp_retry.max_retries", normalized.dnpMaxRetries],
      [
        "feature.callified.dnp_retry.interval_minutes",
        normalized.dnpIntervalMinutes,
      ],
      ["feature.callified.dnp_retry.mode", dnpRetryMode],
      ["feature.callified.dnp_retry.day_interval", normalized.dnpDayInterval],
      ["feature.callified.dnp_retry.time_local", dnpTimeLocal],
      ["feature.callified.pending_retry.enabled", pendingRetryEnabled],
      [
        "feature.callified.pending_retry.max_retries",
        normalized.pendingMaxRetries,
      ],
      [
        "feature.callified.pending_retry.interval_minutes",
        normalized.pendingIntervalMinutes,
      ],
      ["feature.callified.pending_retry.mode", pendingRetryMode],
      [
        "feature.callified.pending_retry.day_interval",
        normalized.pendingDayInterval,
      ],
      ["feature.callified.pending_retry.time_local", pendingTimeLocal],
      ["feature.callified.assign_staff.enabled", assignStaffEnabled],
      ["feature.callified.assign_staff.logic", assignStaffLogic],
      [
        "feature.callified.assign_staff.leads_per_user",
        normalized.assignStaffLeadsPerUser,
      ],
    ];

    setCallSettingsSaving(true);
    automationDirtyRef.current = false; setAutomationDirty(false);
    setAutomationSaveStatus('Saving…');
    try {
      await fetchApi("/api/tenant-settings/callified", {
        method: "PUT",
        body: JSON.stringify({
          settings: settings.map(([key, value]) => ({
            key,
            value: String(value),
          })),
        }),
      });
      setDnpMaxRetries(normalized.dnpMaxRetries);
      setDnpIntervalMinutes(normalized.dnpIntervalMinutes);
      setDnpDayInterval(normalized.dnpDayInterval);
      setPendingMaxRetries(normalized.pendingMaxRetries);
      setPendingIntervalMinutes(normalized.pendingIntervalMinutes);
      setPendingDayInterval(normalized.pendingDayInterval);
      setAssignStaffLeadsPerUser(normalized.assignStaffLeadsPerUser);
      setSavedAutoRefreshEnabled(autoRefreshEnabled);
      setSavedPendingRetryEnabled(pendingRetryEnabled);
      setAutomationSaveStatus('All changes saved.');
      if (close || closeAfterAutomationSaveRef.current) setAiSettingsOpen(false);
      closeAfterAutomationSaveRef.current = false;
      if (!quiet) notify.success(
        !savedPendingRetryEnabled && pendingRetryEnabled
          ? "Call settings saved. Existing eligible Pending leads will be scheduled within one minute using this retry interval."
          : "Call settings saved",
      );
    } catch (e) {
      closeAfterAutomationSaveRef.current = false;
      notify.error(e?.body?.error || "Failed to save call settings");
      automationDirtyRef.current = true;
      setAutomationSaveStatus('Could not save. Use Done to try again.');
    } finally {
      setCallSettingsSaving(false);
    }
  };

  automationSaveRef.current = saveAllCallSettings;
  const automationSettingsKey = JSON.stringify([autoDialNewLeadsEnabled, autoRefreshEnabled, dnpRetryEnabled, dnpMaxRetries, dnpIntervalMinutes, dnpRetryMode, dnpDayInterval, dnpTimeLocal, pendingRetryEnabled, pendingMaxRetries, pendingIntervalMinutes, pendingRetryMode, pendingDayInterval, pendingTimeLocal, assignStaffEnabled, assignStaffLogic, assignStaffLeadsPerUser]);
  useEffect(() => {
    if (!aiSettingsOpen || !automationDirty || callSettingsSaving) return undefined;
    const timer = setTimeout(() => { void automationSaveRef.current?.({ close: false, quiet: true }); }, 650);
    return () => clearTimeout(timer);
  }, [aiSettingsOpen, automationDirty, automationSettingsKey, callSettingsSaving]);

  useEffect(() => {
    loadCallSettings();
  }, [loadCallSettings]);
  // is open so we don't trap key events for users not actively creating.
  useEffect(() => {
    if (!creating) return undefined;
    const onKey = (e) => {
      if (
        e.key === "Escape" &&
        !createLeadFieldsPickerOpen &&
        !leadFieldModalOpen
      ) {
        setCreating(false);
        setLeadDuplicate(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [createLeadFieldsPickerOpen, creating, leadFieldModalOpen]);
  useEffect(() => {
    if (!creating || !isGeneric || genericPhoneCountryDetectionRunRef.current)
      return undefined;
    genericPhoneCountryDetectionRunRef.current = true;
    let cancelled = false;
    detectGenericPhoneCountryCode().then((countryCode) => {
      if (
        cancelled ||
        !countryCode ||
        genericPhoneCountryUserChangedRef.current
      )
        return;
      setNewLead((prev) => {
        if (prev.phone || genericPhoneCountryUserChangedRef.current)
          return prev;
        return { ...prev, countryCode };
      });
    });
    return () => {
      cancelled = true;
    };
  }, [creating, isGeneric]);
  useEffect(() => {
    if (!aiSettingsOpen) return undefined;
    const onKey = (e) => {
      if (e.key === "Escape") closeCallSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [aiSettingsOpen, closeCallSettings]);

  const openCreate = () => {
    genericPhoneCountryUserChangedRef.current = false;
    genericPhoneCountryDetectionRunRef.current = false;
    setTravelCountryOpen(false);
    setCreateFieldErrors({ name: "", phone: "" });
    setCreating(true);
  };
  const closeCreate = () => {
    setCreating(false);
    setCreateLeadFieldsPickerOpen(false);
    setTravelCountryOpen(false);
    setLeadDuplicate(null);
    genericPhoneCountryDetectionRunRef.current = false;
    setCreateFieldErrors({ name: "", phone: "" });
  };

  const saveCreateLeadFieldPrefs = ({ visible, required }) => {
    if (!isGeneric) return;
    const allowedKeys = new Set(
      createLeadFieldCatalog.map((field) => field.key),
    );
    const lockedVisibleKeys = createLeadFieldCatalog
      .filter((field) => field.lockedVisible)
      .map((field) => field.key);
    const normalizedVisible = [
      ...new Set([
        ...lockedVisibleKeys,
        ...visible.filter((key) => allowedKeys.has(key)),
      ]),
    ];
    const visibleSet = new Set(normalizedVisible);
    const lockedRequiredKeys = createLeadFieldCatalog
      .filter((field) => field.lockedRequired)
      .map((field) => field.key);
    const normalizedRequired = [
      ...new Set([
        ...lockedRequiredKeys,
        ...required.filter(
          (key) => allowedKeys.has(key) && visibleSet.has(key),
        ),
      ]),
    ];
    const nextQuickAddSnapshot = isAdmin
      ? Object.fromEntries(
          createLeadFieldCatalog.map((field) => [
            field.key,
            visibleSet.has(field.key),
          ]),
        )
      : tenantQuickAddSnapshot;
    const nextRequiredSnapshot = isAdmin
      ? Object.fromEntries(
          createLeadFieldCatalog.map((field) => [
            field.key,
            normalizedRequired.includes(field.key),
          ]),
        )
      : tenantRequiredSnapshot;
    const normalized = {
      visible: normalizedVisible,
      required: normalizedRequired,
      quickAddSnapshot: nextQuickAddSnapshot,
      requiredSnapshot: nextRequiredSnapshot,
    };
    setSavedCreateLeadFieldPrefs(normalized);
    try {
      window.localStorage.setItem(
        createLeadFieldsStorageKey,
        JSON.stringify(normalized),
      );
    } catch (_err) {
      notify.error("Could not save Create Lead field preferences.");
    }
    setCreateLeadFieldsPickerOpen(false);

    // Generic CRM admins edit the tenant-wide Quick-add selection from the
    // same Customize-fields surface. Non-admin users retain the established
    // personal-only preferences and never write organization settings.
    if (isAdmin) {
      const previousConfig = tenantFieldConfig;
      const nextOverrides = { ...(tenantFieldConfig?.fieldOverrides || {}) };
      for (const field of createLeadFieldCatalog) {
        nextOverrides[field.configId] = {
          ...(nextOverrides[field.configId] || {}),
          quickAdd: visibleSet.has(field.key),
          required: normalizedRequired.includes(field.key),
        };
      }
      const nextConfig = {
        ...(tenantFieldConfig || {}),
        fieldOverrides: nextOverrides,
      };
      setTenantFieldConfig(nextConfig);
      void fetchApi(
        `/api/tenant-settings/${encodeURIComponent(GENERIC_FIELD_CONFIG_SETTING_KEY)}`,
        {
          method: "PUT",
          body: JSON.stringify({
            value: JSON.stringify(nextConfig),
            category: "fields",
          }),
        },
      ).catch((error) => {
        setTenantFieldConfig(previousConfig);
        notify.error(
          error?.body?.error ||
            error?.message ||
            "Could not update tenant Quick-add fields.",
        );
      });
    }
  };

  const createSeparateProductLead = async () => {
    const phoneOut =
      isWellness || isTravel
        ? String(newLead.phone || "").trim()
        : newLead.phone
          ? `${newLead.countryCode} ${newLead.phone}`
          : "";
    setCreatingDuplicateLead(true);
    try {
      await fetchApi("/api/contacts?force=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...newLead,
          name: String(newLead.name || "").trim(),
          phone: phoneOut,
          countryCode: undefined,
          skipInitialAssignee: isGeneric ? true : undefined,
        }),
      });
      setNewLead({
        name: "",
        email: "",
        company: "",
        title: "",
        countryCode: "+1",
        phone: "",
        source: "Organic",
        status: isGeneric ? "New" : "Lead",
        ...(isGeneric ? { website: "" } : {}),
        customFields: {},
      });
      setLeadDuplicate(null);
      setCreating(false);
      notify.success("Separate product lead created successfully");
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to create lead");
    } finally {
      setCreatingDuplicateLead(false);
      fetchLeads({ background: true });
    }
  };

  const handleCreateLead = async (e) => {
    e.preventDefault();

    // #557 (HI-08)  client-side hardening. Order:
    //   1. Trim required fields + reject whitespace-only (preserves #337).
    //   2. Per-field length caps (rejects, doesn't silently truncate, so the
    //      user knows they need to shorten the input).
    //   3. Control-character rejection (NUL, BEL, VT, DEL, etc.)  these are
    //      never legitimate in name/email/company/title and usually signal a
    //      paste-from-malicious-source.
    //   4. HTML/script tag pre-strip (defence-in-depth  backend's
    //      sanitizeBody also strips, but surfacing a notice is better UX
    //      than the user wondering why their input looks different).
    //   5. Email shape sanity check (cheap regex  backend stays the source
    //      of truth for the strict validation).
    // The backend at routes/contacts.js + sanitizeBody is still the source
    // of truth; these are just guard rails for fast feedback.
    const trimmedName = (newLead.name || "").trim();
    if (trimmedName.length < 1) {
      // #337: reject whitespace-only names. Toast via global notify helper.
      notify.error("Name is required");
      return;
    }

    // 2. Length caps  match backend Contact column limits (191) for name/
    //    email/company; cap title at 200 (the issue ask). Reject so the user
    //    sees a clear "too long" message rather than a server-side 400.
    const lengthErrors = [];
    for (const [field, max] of Object.entries(FIELD_LIMITS)) {
      const v = String(newLead[field] || "");
      if (v.length > max) {
        lengthErrors.push(`${field} is too long (${v.length}/${max} chars)`);
      }
    }
    if (lengthErrors.length > 0) {
      notify.error(lengthErrors.join("; "));
      return;
    }

    // 3. Control-character rejection across all text fields.
    for (const field of ["name", "email", "company", "title"]) {
      const v = String(newLead[field] || "");
      if (v && CONTROL_CHAR_RE.test(v)) {
        notify.error(`${field} contains invalid control characters`);
        return;
      }
    }

    // 4. HTML/script tag pre-strip  surface what was removed so the user
    //    isn't surprised. We strip just the dangerous TAGS (matching the
    //    server-side sanitizeBody contract); the inner text content is kept.
    const stripped = {};
    let anyStripped = false;
    for (const field of ["name", "company", "title"]) {
      const v = String(newLead[field] || "");
      const result = stripDangerousTags(v);
      stripped[field] = result.value;
      if (result.stripped) anyStripped = true;
    }
    if (anyStripped) {
      notify.info("HTML markup was removed from your input before submitting.");
    }
    // Re-trim the stripped name in case stripping the tags reduced it to
    // whitespace (e.g. the user submitted JUST `<img onerror=>`). Use
    // nullish-coalesce, NOT logical-OR, so an empty-string result of the
    // strip falls through to the empty-name guard rather than reverting
    // to the un-stripped original.
    const finalName = String(stripped.name ?? trimmedName).trim();
    if (finalName.length < 1) {
      notify.error("Name is required");
      return;
    }
    if (isGeneric && !LEAD_NAME_RE.test(finalName)) {
      notify.error("Name can contain letters and spaces only");
      return;
    }

    // 5. Email shape  basic regex (matches backend lib/validateContactInput
    //    + CSV importer). The backend rejects with 400 either way.
    //    #600: under wellness, email is OPTIONAL (Patient intake mirrors this);
    //    phone becomes the required identifier instead.
    const email = String(newLead.email || "").trim();
    if (isWellness || (isGeneric && !createLeadRequiredFieldSet.has("email"))) {
      if (email && !EMAIL_RE.test(email)) {
        notify.error("Please enter a valid email address");
        return;
      }
    } else if (!email || !EMAIL_RE.test(email)) {
      notify.error("Please enter a valid email address");
      return;
    }

    if (isGeneric) {
      const requiredField = createLeadFieldCatalog.find((field) => {
        if (
          !createLeadRequiredFieldSet.has(field.key) ||
          field.key === "name" ||
          field.key === "email"
        ) {
          return false;
        }
        const value = field.key.startsWith("custom:")
          ? newLead.customFields?.[field.key.slice("custom:".length)]
          : newLead[field.key];
        return (
          value === undefined ||
          value === null ||
          value === false ||
          (typeof value === "string" && !value.trim()) ||
          (Array.isArray(value) && value.length === 0)
        );
      });
      if (requiredField) {
        notify.error(`${requiredField.label} is required`);
        return;
      }
    }

    // Keep established Wellness/Travel behavior intact. Only Generic CRM uses
    // the country-specific national-number contract introduced by this PR.
    let phone = String(newLead.phone || "").trim();
    if (isGeneric) {
      const phoneDigits = phone.replace(/\D/g, "");
      const [phoneMinDigits, phoneMaxDigits] = getLeadPhoneRule(
        newLead.countryCode,
      );
      if (
        phoneDigits &&
        (phoneDigits.length < phoneMinDigits ||
          phoneDigits.length > phoneMaxDigits)
      ) {
        notify.error(
          `Enter a valid ${newLead.countryCode} phone number (${phoneMinDigits === phoneMaxDigits ? phoneMinDigits : `${phoneMinDigits}-${phoneMaxDigits}`} digits).`,
        );
        return;
      }
      if (
        phoneDigits &&
        newLead.countryCode === "+91" &&
        !/^[6-9]\d{9}$/.test(phoneDigits)
      ) {
        notify.error("Enter a valid +91 mobile number starting with 6-9.");
        return;
      }
      phone = phoneDigits;
    } else if (isWellness) {
      const phoneClean = phone.replace(/[\s\-()]/g, "");
      if (!phoneClean) {
        notify.error("Phone is required");
        return;
      }
      if (!INDIAN_MOBILE_RE.test(phoneClean)) {
        notify.error(
          "Enter a valid mobile number (10 digits, starting 6-9; +91 prefix optional).",
        );
        return;
      }
      phone = phoneClean;
    } else if (isTravel && phone) {
      const phoneInstance = travelPhoneInputRef.current?.getInstance();
      const phoneType = phoneInstance?.getNumberType();
      const isMobileType =
        phoneType === "MOBILE" || phoneType === "FIXED_LINE_OR_MOBILE";
      if (
        !travelPhoneValid ||
        !phoneInstance?.isValidNumber() ||
        !isMobileType
      ) {
        notify.error("Enter a valid mobile number");
        return;
      }
    }

    // Generic CRM uses targeted feedback because this form disables native
    // validation. Other verticals retain their established validation flow.
    if (isGeneric && !SOURCE_OPTIONS.includes(newLead.source)) {
      notify.error("Please select a valid lead source");
      return;
    }
    if (
      isGeneric &&
      !COUNTRY_CODES.some(({ code }) => code === newLead.countryCode)
    ) {
      notify.error("Please select a valid country code");
      return;
    }
    for (const field of isGeneric ? ["company", "title", "website"] : []) {
      const value = String(newLead[field] || "");
      if (value && CONTROL_CHAR_RE.test(value)) {
        notify.error(`${field} contains invalid control characters`);
        return;
      }
    }
    // #315: refetch leads after a successful create so the "All Leads" pipeline
    // counter chip in the header (which reads `leads.length`) refreshes
    // immediately. Pre-fix the await on the create call could throw and skip
    // the refetch, leaving the header counter stuck on the stale count even
    // when the row was inserted server-side. Wrap in try/finally so the
    // refresh always runs and the form is reset on success.
    try {
      // Generic CRM: prepend the picker's country code (the input field
      // is the local-part). Wellness: phone is already canonicalised by
      // the +91-optional regex above  store as-is.
      const phoneOut =
        isWellness || isTravel
          ? phone
          : newLead.phone
            ? `${newLead.countryCode}${isGeneric ? "" : " "}${newLead.phone}`
            : "";
      await fetchApi("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...newLead,
          name: trimmedName,
          phone: phoneOut,
          countryCode: undefined,
          skipInitialAssignee: isGeneric ? true : undefined,
        }),
      });
      setNewLead({
        name: "",
        email: "",
        company: "",
        title: "",
        countryCode: isTravel ? "+91" : "+1",
        phone: "",
        source: "Organic",
        status: isGeneric ? "New" : "Lead",
        ...(isGeneric ? { website: "" } : {}),
        customFields: {},
      });
      // #892  close the drawer on successful create; the list refresh
      // below puts the new row at the top so the user sees the result.
      closeCreate();
      if (isGeneric) notify.success("Lead created successfully");
    } catch (err) {
      if (err?.body?.code === "DUPLICATE_CONTACT") {
        setLeadDuplicate({
          existingContactId: err.body.existingContactId,
          matchedBy: err.body.matchedBy,
          contact: err.body.contact,
        });
      } else {
        notify.error(
          err?.body?.error || err?.message || "Failed to create lead",
        );
      }
    } finally {
      fetchLeads({ background: true });
    }
  };

  const handleConvert = async (id) => {
    // Travel's legacy CRM pipeline moves a lead one step to Prospect. Wellness
    // uses its clinic-specific journey stages on lead detail instead.
    const body = { status: "Prospect" };

    await fetchApi(`/api/contacts/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    fetchLeads({ background: true });
  };

  const openEdit = (lead) => {
    const splitName = splitLeadName(lead.name);
    const latestNote = (lead.activities || [])
      .filter((activity) => activity.type === "Note" && activity.description)
      .reduce(
        (latest, activity) =>
          !latest || new Date(activity.createdAt) > new Date(latest.createdAt)
            ? activity
            : latest,
        null,
      );
    setEditForm({
      name: lead.name || "",
      email: lead.email || "",
      company: lead.company || "",
      title: lead.title || "",
      source: lead.source || "",
      phone: lead.phone || "",
      medium: lead.medium || "",
      subBrand: lead.subBrand || "",
      tags: normalizeLeadTags(lead.tags).join(", "),
      assignedToId: lead.assignedToId ? String(lead.assignedToId) : "",
      status: genericLeadStatusValue(lead.status),
      firstName: splitName.firstName,
      lastName: splitName.lastName,
      website: lead.website || "",
      linkedin: lead.linkedin || "",
      industry: lead.industry || "",
      companySize: lead.companySize ?? "",
      note: plainTextLeadNote(latestNote?.description || lead.note || lead.description),
      noteActivityId: latestNote?.id || null,
      stateCode: lead.stateCode || "",
      firstTouchSource: lead.firstTouchSource || "",
      lastTouchSource: lead.lastTouchSource || "",
      treatmentOfInterest: lead.treatmentOfInterest || "",
      birthDate: toDateInputValue(lead.birthDate),
      anniversary: toDateInputValue(lead.anniversary),
      gst: lead.gst || "",
      billingStateCode: lead.billingStateCode || "",
      callifiedCampaignId: lead.callifiedCampaignId ? String(lead.callifiedCampaignId) : "",
      callifiedLeadStatus: normalizeCallStatus(lead.callifiedLeadStatus),
      customFields: { ...(lead.customFields || {}) },
    });
    setEditFieldErrors({});
    setEditing(lead);
  };

  const submitEdit = async (e) => {
    e.preventDefault();
    const editName = editForm.name.trim();
    if (!editName) {
      if (isGeneric) setEditFieldErrors((previous) => ({ ...previous, name: "Name is required" }));
      else notify.error("Name is required");
      return;
    }
    if (isGeneric && !LEAD_NAME_RE.test(editName)) {
      setEditFieldErrors((previous) => ({ ...previous, name: "Name can contain letters and spaces only" }));
      return;
    }
    setEditSaving(true);
    try {
      if (isGeneric) {
        const payload = {};
        const customFields = {};
        let noteFieldIncluded = false;
        for (const field of genericRowEditFields) {
          if (field.type === "custom") {
            customFields[field.customField.fieldKey] =
              editForm.customFields?.[field.customField.fieldKey];
            continue;
          }
          const key = field.formKey || field.key;
          if (key === "note") {
            noteFieldIncluded = true;
            continue;
          }
          // First/Last Name are virtual Generic CRM columns derived from the
          // canonical Contact.name field. Their inputs keep editForm.name in
          // sync above, so sending these virtual keys to Prisma makes the
          // entire contact update fail with PrismaClientValidationError.
          if (key === "firstName" || key === "lastName") continue;
          if (key === "tags") {
            payload.tags = normalizeLeadTags(
              String(editForm.tags || "").split(","),
            );
            continue;
          }
          if (key === "assignedToId" || key === "callifiedCampaignId") {
            payload[key] = editForm[key] === "" ? null : Number(editForm[key]);
            continue;
          }
          if (key === "birthDate" || key === "anniversary") {
            payload[key] = editForm[key] || null;
            continue;
          }
          payload[key] = typeof editForm[key] === "string"
            ? editForm[key].trim()
            : editForm[key];
        }
        if (Object.keys(customFields).length) payload.customFields = customFields;

        const phoneError = payload.phone
          ? validateGenericCrmInlinePhone(payload.phone)
          : "";
        if (phoneError) {
          return;
        }
        const emailError = payload.email
          ? getGenericInlineEmailError(payload.email)
          : "";
        if (emailError) {
          return;
        }

        let updatedLead = editing;
        if (Object.keys(payload).length) {
          updatedLead = await fetchApi(`/api/contacts/${editing.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
        }
        let savedNoteActivity = null;
        if (noteFieldIncluded && editForm.note.trim()) {
          const notePayload = {
            description: editForm.note.trim(),
            richDescriptionBase64: encodeRichTextHtml(editForm.note.trim()),
          };
          if (editForm.noteActivityId) {
            savedNoteActivity = await fetchApi(
              `/api/contacts/${editing.id}/activities/${editForm.noteActivityId}`,
              { method: "PATCH", body: JSON.stringify(notePayload) },
            );
          } else {
            savedNoteActivity = await fetchApi(
              `/api/contacts/${editing.id}/activities`,
              {
                method: "POST",
                body: JSON.stringify({ type: "Note", ...notePayload }),
              },
            );
          }
        }
        const savedUpdatedAt = updatedLead?.updatedAt || new Date().toISOString();
        setLeads((previous) => previous.map((row) => row.id === editing.id
          ? {
              ...row,
              ...payload,
              ...(payload.customFields
                ? { customFields: { ...(row.customFields || {}), ...payload.customFields } }
                : {}),
              ...(noteFieldIncluded && savedNoteActivity
                ? {
                    activities: editForm.noteActivityId
                      ? (row.activities || []).map((activity) =>
                          activity.id === editForm.noteActivityId
                            ? { ...activity, ...savedNoteActivity, description: editForm.note.trim() }
                            : activity)
                      : [{
                          ...savedNoteActivity,
                          type: savedNoteActivity?.type || "Note",
                          description: savedNoteActivity?.description || editForm.note.trim(),
                          createdAt: savedNoteActivity?.createdAt || new Date().toISOString(),
                        }, ...(row.activities || [])],
                  }
                : {}),
              updatedAt: savedUpdatedAt,
            }
          : row));
        notify.success("Lead updated");
        setEditing(null);
        return;
      }
      const updatedLead = await fetchApi(`/api/contacts/${editing.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          email: editForm.email.trim(),
          company: editForm.company.trim(),
          title: editForm.title.trim(),
          source: editForm.source,
          customFields: editForm.customFields || {},
        }),
      });
      const savedUpdatedAt = updatedLead?.updatedAt || new Date().toISOString();
      setLeads((prev) =>
        prev.map((row) =>
          row.id === editing.id
            ? {
                ...row,
                name: editName,
                email: editForm.email.trim(),
                company: editForm.company.trim(),
                title: editForm.title.trim(),
                source: editForm.source,
                customFields: editForm.customFields || {},
                updatedAt: savedUpdatedAt,
              }
            : row,
        ),
      );
      notify.success("Lead updated");
      setEditing(null);
    } catch (err) {
      const field = isGeneric ? genericEditErrorField(err) : "";
      if (field) {
        setEditFieldErrors((previous) => ({
          ...previous,
          [field]: err?.body?.error || err?.message || "Invalid value",
        }));
      } else {
        notify.error(err?.body?.error || err?.message || "Failed to update lead");
      }
    } finally {
      setEditSaving(false);
    }
  };

  const handleDelete = async (lead) => {
    if (isGeneric && lead.emailGroupChildren?.length) {
      setGroupDeleteLead(lead);
      return;
    }
    const ok = await notify.confirm({
      title: "Delete lead?",
      message: `Delete "${lead.name}"? This permanently removes the contact. This can't be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
      destructive: true,
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/contacts/${lead.id}`, { method: "DELETE" });
      notify.success("Lead deleted");
      fetchLeads({ background: true });
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to delete lead");
    }
  };

  const handleAssign = async (contactId, assignedToId) => {
    try {
      const updated = await fetchApi(`/api/contacts/${contactId}/assign`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedToId: assignedToId || null }),
      });
      const ownerId =
        updated?.assignedToId ?? (assignedToId ? Number(assignedToId) : null);
      const owner =
        updated?.assignedTo ??
        staff.find((member) => String(member.id) === String(ownerId)) ??
        null;
      setLeads((rows) =>
        rows.map((lead) =>
          lead.id === contactId
            ? { ...lead, assignedToId: ownerId, assignedTo: owner }
            : lead,
        ),
      );
      notify.success(
        ownerId
          ? `Assigned to ${owner?.name || owner?.email || "staff member"}`
          : "Assignment cleared",
      );
      if (assigneeFilter) fetchLeads({ background: true });
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to assign lead");
      fetchLeads({ background: true });
    }
  };

  const handleBulkAssign = async (override) => {
    const assignedToId = override === null || typeof override === "string" || typeof override === "number" ? override : bulkAgent;
    if (selectedLeads.length === 0 || bulkWorking.current) return;
    bulkWorking.current = true;
    setBulkProgress({ done: 0, total: selectedLeads.length });
    try {
      await runLeadBatches('/api/contacts/bulk-assign', 'PUT', selectedLeads, { assignedToId: assignedToId || null }, setBulkProgress);
      setSelectedLeads([]);
      setBulkAgent("");
      fetchLeads({ background: true });
    } catch (error) {
      notify.error(error.message || 'Assignment stopped. Completed batches are saved.');
      fetchLeads({ background: true });
    } finally { bulkWorking.current = false; setBulkProgress(null); }
  };

  const handleBulkDelete = async () => {
    if (selectedLeads.length === 0 || bulkWorking.current) return;

    const ids = [...selectedLeads];
    const ok = await notify.confirm({
      title: "Delete selected leads?",
      message: `Delete ${ids.length} selected lead${ids.length === 1 ? "" : "s"}? This can't be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
      destructive: true,
    });
    if (!ok || bulkWorking.current) return;

    setLeadBulkActionsOpen(false);
    setBulkDeleting(true);
    bulkWorking.current = true;
    setBulkProgress({ done: 0, total: ids.length });
    try {
      const res = await runLeadBatches('/api/contacts/bulk-delete', 'DELETE', ids, {}, setBulkProgress);
      const deletedCount = res.deleted;
      if (deletedCount > 0) {
        notify.success(`Deleted ${deletedCount} lead${deletedCount === 1 ? "" : "s"}`);
      } else {
        notify.info("None of the selected leads were deleted.");
      }
      setSelectedLeads([]);
      setBulkAgent("");
    } catch (err) {
      notify.error(
        err?.body?.error || err?.message || "Failed to delete leads",
      );
    } finally {
      setBulkDeleting(false);
      bulkWorking.current = false; setBulkProgress(null);
      fetchLeads({ background: true });
    }
  };

  const handleBulkAssignCampaign = async (campaignId) => {
    if (selectedLeads.length === 0 || bulkWorking.current) return;
    bulkWorking.current = true;
    setBulkProgress({ done: 0, total: selectedLeads.length });
    setBulkCampaignSaving(true);
    const nextId = campaignId ? Number(campaignId) : null;
    const selectedIds = new Set(selectedLeads);
    // Optimistically update all selected rows so the UI feels instant.
    setLeads((prev) =>
      prev.map((l) =>
        selectedIds.has(l.id)
          ? { ...l, callifiedCampaignId: nextId }
          : l,
      ),
    );
    try {
      const res = await runLeadBatches('/api/contacts/bulk-assign-campaign', 'PUT', selectedLeads, { callifiedCampaignId: nextId }, setBulkProgress);
      notify.success(
        `Campaign assigned to ${res.updated} lead${selectedLeads.length === 1 ? "" : "s"}`,
      );
      setBulkCampaignId("");
      setSelectedLeads([]);
      await fetchLeads({ background: true });
      loadCallifiedCampaigns();
    } catch (err) {
      notify.error(
        err?.body?.error || err?.message || "Failed to assign campaign",
      );
      await fetchLeads({ background: true });
    } finally {
      setBulkCampaignSaving(false);
      bulkWorking.current = false; setBulkProgress(null);
    }
  };

  const handleBulkAddTags = async (tags) => {
    if (selectedLeads.length === 0 || !Array.isArray(tags) || tags.length === 0 || bulkWorking.current) return;
    bulkWorking.current = true;
    setBulkProgress({ done: 0, total: selectedLeads.length });
    try {
      const result = await runLeadBatches(
        '/api/contacts/bulk-add-tags',
        'PUT',
        selectedLeads,
        { tags },
        setBulkProgress,
      );
      notify.success(`Added tags to ${result.updated} lead${result.updated === 1 ? '' : 's'}`);
      setSelectedLeads([]);
      await fetchLeads({ background: true });
    } catch (err) {
      notify.error(err?.body?.error || err?.message || 'Failed to add tags to leads');
      await fetchLeads({ background: true });
    } finally {
      bulkWorking.current = false;
      setBulkProgress(null);
    }
  };

  const handleCampaignChange = async (lead, campaignId) => {
    const previousId = lead.callifiedCampaignId
      ? String(lead.callifiedCampaignId)
      : "";
    const nextId = campaignId ? String(campaignId) : "";
    // Optimistically update the local row so the dropdown feels instant even
    // on high-latency deploys.
    setLeads((prev) =>
      prev.map((l) =>
        l.id === lead.id
          ? { ...l, callifiedCampaignId: nextId ? Number(nextId) : null }
          : l,
      ),
    );
    try {
      await fetchApi(`/api/contacts/${lead.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          callifiedCampaignId: nextId ? Number(nextId) : null,
        }),
      });
      // Refetch leads once; reload campaign counts in the background so the
      // dropdown counts stay fresh without blocking the optimistic update.
      await fetchLeads({ background: true });
      loadCallifiedCampaigns();
    } catch (err) {
      // Roll back on failure.
      setLeads((prev) =>
        prev.map((l) =>
          l.id === lead.id
            ? {
                ...l,
                callifiedCampaignId: previousId ? Number(previousId) : null,
              }
            : l,
        ),
      );
      notify.error(
        err?.body?.error || err?.message || "Failed to assign campaign",
      );
    }
  };

  // Poll Callified until a lead's latest call has a transcript, or a timeout
  // passes. The post-call classify reads the latest review from Callified; if
  // the review is still preliminary, the Refresh button re-classifies called
  // leads so the status corrects itself once the final review is available.
  const pollCallCompletion = async (
    lead,
    { callifiedLeadId, timeoutMs = 120_000, intervalMs = 3000 } = {},
  ) => {
    const start = Date.now();
    let resolvedId = callifiedLeadId || null;
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, intervalMs));
      try {
        if (!resolvedId) {
          const latest = await fetchApi(
            `/api/callified/calls/lead/${lead.id}/latest`,
          );
          resolvedId = latest?.callifiedLeadId || null;
          if (!resolvedId) continue;
        }
        const details = await fetchApi(
          `/api/callified/calls/${resolvedId}/details`,
        );
        const transcripts = details?.transcripts || [];
        if (transcripts.length > 0) {
          return { completed: true, callifiedLeadId: resolvedId, details };
        }
      } catch (e) {
        console.error(
          `[leads] poll call completion for ${lead.id} failed:`,
          e?.message,
        );
      }
    }
    return { completed: false, callifiedLeadId: resolvedId };
  };

  // Sequential one-by-one call queue. Accepts an array of { lead, campaignId }.
  const runCallQueue = async (items) => {
    if (!Array.isArray(items) || items.length === 0) return;
    if (isGeneric) {
      await fetchApi('/api/callified/dial-jobs', { method: 'POST', silent: true, body: JSON.stringify({ contactIds: items.map(item => item.lead.id) }) });
      setDialRunsVersion(version => version + 1);
      return;
    }
    setCallQueue(items.map((it) => ({ ...it, status: "pending" })));
    setCallQueueActive(true);
    const completed = [];
    const failed = [];

    for (let i = 0; i < items.length; i += 1) {
      const { lead, campaignId } = items[i];
      setCallQueue((prev) =>
        prev.map((it, idx) => (idx === i ? { ...it, status: "calling" } : it)),
      );
      let result;
      try {
        result = await fetchApi(`/api/callified/leads/${lead.id}/call`, {
          method: "POST",
          body: JSON.stringify({ campaignId: Number(campaignId) }),
        });
      } catch (err) {
        const msg = err?.body?.error || err?.message || "Call failed";
        failed.push({ lead, error: msg });
        setCallQueue((prev) =>
          prev.map((it, idx) =>
            idx === i ? { ...it, status: "failed", error: msg } : it,
          ),
        );
        continue;
      }

      // Wait for the call to actually finish at Callified before moving on so
      // the queue never dials two people at the same time.
      setCallQueue((prev) =>
        prev.map((it, idx) =>
          idx === i ? { ...it, status: "waiting_for_completion" } : it,
        ),
      );
      const poll = await pollCallCompletion(lead, {
        callifiedLeadId: result?.callifiedLeadId,
      });
      completed.push({ lead, callifiedLeadId: poll.callifiedLeadId });
      setCallQueue((prev) =>
        prev.map((it, idx) =>
          idx === i ? { ...it, status: "completed" } : it,
        ),
      );
    }

    setCallQueueActive(false);
    setTimeout(() => setCallQueue([]), 4000);
    const freshLeads = await fetchLeads({ background: true });
    if (isGeneric && completed.length > 0 && freshLeads?.length > 0) {
      // Re-classify the leads we just called so their Callified Status updates
      // from the latest transcript/score without requiring a browser reload.
      const dialedIds = new Set(completed.map((c) => c.lead.id));
      classifyVisibleLeads(
        freshLeads.filter((l) => dialedIds.has(l.id)),
        { force: true },
      );
    }

    const parts = [];
    if (completed.length) parts.push(`${completed.length} called`);
    if (failed.length) parts.push(`${failed.length} failed`);
    if (parts.length) notify.success(`Dial queue done: ${parts.join(", ")}`);
  };

  const genericDialSubmitting = useRef(false);
  const handleDialSelectedLeads = async () => {
    if (selectedLeads.length === 0) return;
    if (isGeneric) {
      if (genericDialSubmitting.current) return;
      genericDialSubmitting.current = true;
      try {
        await fetchApi('/api/callified/dial-jobs', { method: 'POST', silent: true, body: JSON.stringify({ contactIds: [...selectedLeads] }) });
        setDialRunsVersion(version => version + 1);
        notify.success('Eligible selected leads queued for calling.');
      } catch (error) {
        notify.error(error.message || 'Unable to start calling.');
      } finally {
        genericDialSubmitting.current = false;
      }
      return;
    }
    const selectedRows = leads.filter((l) => selectedLeads.includes(l.id));
    const missingPhone = selectedRows.filter((l) => !l.phone);
    const missingCampaign = selectedRows.filter((l) => !l.callifiedCampaignId);
    const dialable = selectedRows.filter(
      (l) => l.phone && l.callifiedCampaignId,
    );

    if (dialable.length === 0) {
      notify.error(
        `No dialable leads selected. ${missingPhone.length} missing phone, ${missingCampaign.length} missing campaign.`,
      );
      return;
    }

    if (missingPhone.length || missingCampaign.length) {
      notify.info(
        `Dialing ${dialable.length} leads. Skipped ${missingPhone.length} without phone and ${missingCampaign.length} without campaign.`,
      );
    }

    const items = dialable.map((l) => ({
      lead: l,
      campaignId: l.callifiedCampaignId,
    }));
    runCallQueue(items);
  };

  const handleDialSelectedCampaigns = async (statuses, byStatus = false) => {
    if ((!byStatus && !selectedCampaignIds.length) || !statuses.length || genericDialSubmitting.current) return;
    genericDialSubmitting.current = true;
    try {
      const audience = byStatus ? { byStatus: true } : { campaignIds: selectedCampaignIds.map(Number) };
      await fetchApi('/api/callified/dial-jobs', { method: 'POST', silent: true, body: JSON.stringify({ ...audience, statuses }) });
      setDialRunsVersion(version => version + 1);
      notify.success(byStatus ? 'Leads with the selected statuses queued for calling.' : 'Eligible campaign leads queued for calling.');
    } catch (error) {
      notify.error(error.message || 'Unable to start calling.');
    } finally {
      genericDialSubmitting.current = false;
    }
  };

  const handleLeadStatusChange = async (lead, status) => {
    try {
      const result = await fetchApi(
        `/api/callified/leads/${lead.id}/lead-status`,
        {
          method: "PUT",
          body: JSON.stringify({ status }),
        },
      );
      setLeads((prev) =>
        prev.map((l) =>
          l.id === lead.id
            ? {
                ...l,
                callifiedLeadStatus: result?.callifiedLeadStatus ?? status,
                callifiedLeadStatusSource:
                  result?.callifiedLeadStatusSource ?? "manual",
                callifiedLeadStatusReason:
                  result?.callifiedLeadStatusReason ??
                  "Status changed manually by user.",
                callifiedLeadStatusUpdatedAt:
                  result?.callifiedLeadStatusUpdatedAt ??
                  new Date().toISOString(),
                assignedToId: result?.assignedToId ?? l.assignedToId,
                assignedTo: result?.assignedTo ?? l.assignedTo,
              }
            : l,
        ),
      );
    } catch (err) {
      notify.error(
        err?.body?.error || err?.message || "Failed to update lead status",
      );
    } finally {
      await fetchLeads({ background: true });
    }
  };

  const resetFilters = () => {
    setDuplicateOnly(false);
    setNameStartsWith("");
    setSourceFilter("");
    setSubBrandFilter("");
    setStageFilter("");
    setCampaignFilter("");
    setLeadStatusFilter("");
    setAssigneeFilter("");
    setScoreMin("");
    setScoreMax("");
    setSearchTerm("");
    setAdvancedFilters([]);
    setLeadsPage(0);
    // Drop drill-down params (e.g. ?webForm= from the Web Forms eye icon)
    // so the web-form filter does not re-seed on the next render or refresh
    // and the list reloads unfiltered.
    setDrillParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        ["callStatus", "source", "assignee", "webForm", ...(isGeneric ? ["medium", "filters"] : [])].forEach((key) =>
          next.delete(key),
        );
        return next;
      },
      { replace: true },
    );
  };
  const applyAssistantFilters = (spec = {}) => {
    const next = buildAssistantFilterState(spec);
    setSearchTerm(next.searchTerm);
    setNameStartsWith(next.nameStartsWith);
    setSourceFilter(next.sourceFilter);
    setSubBrandFilter("");
    setStageFilter("");
    setCampaignFilter("");
    setLeadStatusFilter(next.leadStatusFilter);
    setAssigneeFilter(next.assigneeFilter);
    setScoreMin(next.scoreMin);
    setScoreMax(next.scoreMax);
    setAdvancedFilters(next.advancedFilters);
    setLeadsPage(0);
    fetchLeads({
      background: true,
      pageOverride: 1,
      filterOverrides: {
        searchTerm: next.searchTerm,
        nameStartsWith: next.nameStartsWith,
        sourceFilter: next.sourceFilter,
        campaignFilter: "",
        leadStatusFilter: next.leadStatusFilter,
        assigneeFilter: next.assigneeFilter,
        scoreMin: next.scoreMin,
        scoreMax: next.scoreMax,
        advancedFilters: next.advancedFilters,
      },
    });
  };
  const hasActiveLeadFilters = Boolean(
    searchTerm.trim() ||
    nameStartsWith ||
    sourceFilter ||
    subBrandFilter ||
    stageFilter ||
    campaignFilter ||
    leadStatusFilter ||
    assigneeFilter ||
    scoreMin ||
    scoreMax ||
    advancedFilters.length > 0,
  );
  const mediumDrilldownFilter = isGeneric && restoredLeadsTableState.mediumFilter
    ? {
        field: "medium",
        label: "Medium",
        kind: "text",
        operator: "contains",
        values: [restoredLeadsTableState.mediumFilter],
        valueLabels: [restoredLeadsTableState.mediumFilter],
      }
    : null;
  const ownerDrilldownFilter = isGeneric && assigneeFilter
    ? {
        field: "assignedToId",
        label: "Sales Owner",
        kind: "id",
        operator: "contains",
        values: [assigneeFilter],
        valueLabels: [assigneeFilter],
      }
    : null;
  const filterPanelFilters = [
    ...advancedFilters,
    ...(mediumDrilldownFilter && !advancedFilters.some((filter) => filter.field === "medium")
      ? [mediumDrilldownFilter]
      : []),
    ...(ownerDrilldownFilter && !advancedFilters.some((filter) => filter.field === "assignedToId")
      ? [ownerDrilldownFilter]
      : []),
  ];

  const toggleSelect = (id) => {
    setSelectedLeads((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleSelectAll = () => {
    const visibleLeadIds = paginatedLeads.map((lead) => lead.id);
    if (visibleLeadIds.length === 0) return;
    setSelectedLeads((previous) => {
      const selectedIds = new Set(previous);
      const allVisibleSelected = visibleLeadIds.every((id) =>
        selectedIds.has(id),
      );
      if (allVisibleSelected) {
        const visibleIds = new Set(visibleLeadIds);
        return previous.filter((id) => !visibleIds.has(id));
      }
      return [
        ...previous,
        ...visibleLeadIds.filter((id) => !selectedIds.has(id)),
      ];
    });
  };

  const selectLeadIds = (ids) => {
    setSelectedLeads((previous) => Array.from(new Set([...previous, ...ids])));
  };

  const selectCurrentPageLeads = () => {
    selectLeadIds(paginatedLeads.map((lead) => lead.id));
  };

  const selectAllPresentLeads = () => {
    selectLeadIds(filteredLeads.map((lead) => lead.id));
  };

  const getExportLeadIds = async () => {
    let visibleIds;
    if (isGeneric) {
      const ids = new Set();
      let afterId = 0;
      do {
        const batch = await fetchApi(
          `/api/contacts?status=Lead&fields=ids&afterId=${afterId}${leadFiltersQuery}`,
          { silent: true },
        );
        if (!Array.isArray(batch?.ids) || (batch.nextAfterId !== null && !(batch.nextAfterId > afterId))) {
          throw new Error("Unable to load the filtered leads for export.");
        }
        batch.ids.forEach((id) => ids.add(id));
        afterId = batch.nextAfterId;
      } while (afterId !== null);
      visibleIds = [...ids];
    } else {
      visibleIds = filteredLeads.map((lead) => lead.id);
    }

    if (!selectedLeads.length) return visibleIds;
    const selectedIds = new Set(selectedLeads.map(String));
    return visibleIds.filter((id) => selectedIds.has(String(id)));
  };

  const getLeadExportBody = async (_format, selectedColumnKeys = []) => ({
    leadIds: await getExportLeadIds(),
    columns: leadExportColumnOptions
      .filter((column) => selectedColumnKeys.includes(String(column.key)))
      .map(({ key, label }) => ({ key, label })),
  });

  const selectAllLeadResults = async () => {
    if (allResultsRequest.current || leadPagination.filtersQuery !== leadFiltersQuery) return;
    const controller = new AbortController();
    allResultsRequest.current = controller;
    setSelectingAllResults(true);
    try {
      const ids = new Set();
      let afterId = 0;
      do {
        const batch = await fetchApi(
          `/api/contacts?status=Lead&fields=ids&afterId=${afterId}${leadFiltersQuery}`,
          { signal: controller.signal, silent: true },
        );
        if (controller.signal.aborted) return;
        if (!Array.isArray(batch?.ids) || (batch.nextAfterId !== null && !(batch.nextAfterId > afterId))) {
          throw new Error("Invalid lead selection response");
        }
        batch.ids.forEach((id) => ids.add(id));
        afterId = batch.nextAfterId;
      } while (afterId !== null);
      setSelectedLeads([...ids]);
      if (ids.size !== leadPagination.leadTotal) void fetchLeads({ background: true });
    } catch {
      if (!controller.signal.aborted) notify.error("Unable to select all results. Try again.");
    } finally {
      if (allResultsRequest.current === controller) {
        allResultsRequest.current = null;
        if (!controller.signal.aborted) setSelectingAllResults(false);
      }
    }
  };

  const handleLeadBulkActionsToggle = () => {
    if (leadBulkActionsOpen) {
      setLeadBulkActionsOpen(false);
      return;
    }
    setLeadBulkActionsOpen(true);
  };

  const handleChange = (field, value) => {
    if (isGeneric && field === "name") {
      const sanitizedName = sanitizeLeadNameInput(value);
      if (sanitizedName !== value) {
        setCreateFieldErrors((prev) => ({
          ...prev,
          name: "Name can contain letters and spaces only. Numbers and special characters are not allowed.",
        }));
        // Preserve the existing submit-time sanitizer flow for pasted markup
        // and control characters; ordinary digits/symbols are blocked here.
        if (!/[<>]/.test(value) && !CONTROL_CHAR_RE.test(value)) return;
      } else {
        setCreateFieldErrors((prev) => ({ ...prev, name: "" }));
      }
    }
    if (isGeneric && field === "phone") {
      const rawPhone = String(value);
      const digitsOnlyPhone = rawPhone.replace(/\D/g, "");
      setCreateFieldErrors((prev) => ({
        ...prev,
        phone: /\D/.test(rawPhone)
          ? "Phone number can contain digits only."
          : "",
      }));
      value = digitsOnlyPhone;
    }
    setNewLead((prev) => ({ ...prev, [field]: value }));
  };

  const sourceFilterOptions = isWellness
    ? WELLNESS_SOURCE_OPTIONS
    : isTravel
      ? TRAVEL_SOURCE_OPTIONS
      : SOURCE_OPTIONS.map((src) => ({ value: src, label: src }));

  const matchesSource = (leadSource, filterValue) => {
    if (!filterValue) return true;
    return (
      String(leadSource || "").toLowerCase() ===
      String(filterValue).toLowerCase()
    );
  };

  const leadMatchesStage = (lead) => {
    if (!stageFilter) return true;
    const deals = dealsByContact[lead.id] || [];
    return deals.some((deal) =>
      [
        deal.pipelineStageId,
        deal.stageId,
        deal.stage,
        deal.pipelineStage?.id,
        deal.pipelineStage?.name,
        deal.pipelineStage?.title,
      ].some((value) => String(value ?? "") === stageFilter),
    );
  };
  const customFieldByKey = useMemo(
    () =>
      new Map(customFieldDefs.map((field) => [`cf_${field.fieldKey}`, field])),
    [customFieldDefs],
  );
  // Generic CRM imports must use the same live field catalog as Field Config
  // and the Leads table. Keep the built-in fallback for the first render, but
  // merge in the API catalog/custom definitions so newly configured fields,
  // labels, types, and choices are immediately available to the mapper.
  const genericLeadImportFields = useMemo(() => {
    if (!isGeneric) return [];
    const catalog = [
      ...GENERIC_LEAD_IMPORT_DEFAULT_FIELDS,
      ...GENERIC_FIELD_CONFIG_SYSTEM_FIELDS,
      ...genericFieldConfigCatalog,
      ...leadColumnCatalog,
      ...customFieldDefs.map((field) => ({
        key: `cf_${field.fieldKey}`,
        fieldKey: field.fieldKey,
        label: field.label,
        fieldType: field.fieldType,
        options: field.options,
      })),
    ];
    const byKey = new Map();
    for (const catalogField of catalog) {
      const key = catalogField.key || catalogField.fieldKey;
      if (!key || byKey.has(key)) continue;
      const customField = customFieldByKey.get(key);
      const overrideId = customField
        ? `custom:${customField.id}`
        : key === "lifecycleStage"
          ? "lifecycleStage"
          : key;
      const override = tenantFieldConfig?.fieldOverrides?.[overrideId] || {};
      byKey.set(key, {
        ...catalogField,
        key,
        fieldKey:
          key === "lifecycleStage"
            ? "lifecycleStageKey"
            : catalogField.fieldKey || (key.startsWith("cf_") ? key.slice(3) : key),
        label: override.label || customField?.label || catalogField.label || key,
        fieldType:
          customField?.fieldType ||
          override.fieldType ||
          catalogField.fieldType ||
          CSV_IMPORT_FIELD_TYPES[key],
        ...(Array.isArray(override.options)
          ? { options: override.options }
          : Array.isArray(customField?.options)
            ? { options: customField.options }
            : {}),
      });
    }
    return [...byKey.values()];
  }, [
    customFieldByKey,
    customFieldDefs,
    genericFieldConfigCatalog,
    isGeneric,
    leadColumnCatalog,
    tenantFieldConfig,
  ]);
  const leadColumnKeySet = useMemo(
    () => new Set(leadColumnCatalog.map((column) => column.key)),
    [leadColumnCatalog],
  );
  const preferredVisibleColumns = useMemo(() => {
    const preferred = Array.isArray(visibleColumns)
      ? visibleColumns
      : [
          ...LEADS_DEFAULT_VISIBLE_COLUMNS,
          ...customFieldDefs.map((field) => `cf_${field.fieldKey}`),
        ];
    const travelTaxonomyColumns = isTravel
      ? customFieldDefs
          .filter((field) => TRAVEL_TAXONOMY_FIELD_KEYS.has(field.fieldKey))
          .map((field) => `cf_${field.fieldKey}`)
      : [];
    const next = isTravel
      ? [...new Set([...preferred, ...travelTaxonomyColumns])]
      : preferred;
    return isGeneric
      ? [
          ...new Set(
            next
              .map((key) => (key === "description" ? "note" : key))
              .filter((key) => !GENERIC_HIDDEN_LEAD_COLUMN_KEYS.has(key)),
          ),
        ]
      : next;
  }, [customFieldDefs, isGeneric, isTravel, visibleColumns]);
  const leadFilterFieldCatalog = useMemo(() => {
    const wellnessTableColumns = [
      { key: "name", label: "Name" },
      { key: "email", label: "Email" },
      { key: "company", label: "Company" },
      { key: "phone", label: "Phone" },
      { key: "aiScore", label: "Lead Score" },
      { key: "source", label: "Source" },
      { key: "tags", label: "Tags" },
      { key: "assignedTo", label: "Assigned To" },
      { key: "createdAt", label: "Created" },
    ];
    // Most table-column keys intentionally match their filter-field keys, so
    // newly added built-in columns participate without another frontend
    // allowlist change. Only legacy columns whose display key differs from
    // the API field need an alias here.
    const columnToFilterFieldAlias = {
      campaign: "callifiedCampaignId",
      callStatus: "callifiedLeadStatus",
      assignedTo: "assignedToId",
      lastUpdated: "updatedAt",
    };
    const catalogColumns = isWellness
      ? wellnessTableColumns
      : isGeneric
        ? [
            ...leadColumnCatalog,
            ...genericFieldConfigCatalog.filter(
              (configColumn) =>
                !leadColumnCatalog.some(
                  (column) => column.key === configColumn.key,
                ),
            ),
          ]
        : leadColumnCatalog.length
          ? leadColumnCatalog
          : preferredVisibleColumns.map((key) => ({ key, label: null }));
    const verticalColumns = isTravel
      ? catalogColumns.filter(
          (column) =>
            column.key === "name" ||
            column.key === "actions" ||
            TRAVEL_LEAD_COLUMN_KEYS.has(column.key) ||
            column.key.startsWith("cf_"),
        )
      : catalogColumns;
    // Lead ID is a Generic CRM system field, independent of whether the
    // table-column catalogue has refreshed yet. Keeping it as an explicit
    // filter definition also makes rolling frontend/backend updates safe.
    const fieldsByKey = new Map(
      isGeneric
        ? [["id", { field: "id", label: "Lead ID", kind: "number" }]]
        : [],
    );
    for (const catalogColumn of verticalColumns) {
      const columnKey =
        isGeneric && catalogColumn.key === "description"
          ? "note"
          : catalogColumn.key;
      const filterFieldAlias = columnToFilterFieldAlias[columnKey];
      const customField = customFieldByKey.get(columnKey);
      const rawFilterFieldKey =
        catalogColumn?.filterField ||
        (customField?.id
          ? `custom_${customField.id}`
          : filterFieldAlias || columnKey);
      const filterFieldKey = isGeneric && rawFilterFieldKey === "lifecycleStageKey"
        ? "status"
        : rawFilterFieldKey;
      fieldsByKey.set(filterFieldKey, {
        field: filterFieldKey,
        label:
          isGeneric && rawFilterFieldKey === "lifecycleStageKey"
            ? "Status"
            : isGeneric && filterFieldKey === "status"
              ? "Status"
              : catalogColumn?.label || customField?.label || null,
        kind:
          isGeneric && filterFieldKey === "status"
            ? "enum"
            : catalogColumn?.filterKind ||
          (customField
            ? customField.fieldType === "date"
              ? "date"
              : customField.fieldType === "number"
                ? "number"
                : customField.fieldType === "checkbox"
                  ? "boolean"
                  : "text"
            : null),
      });
    }
    if (isTravel) {
      fieldsByKey.set("subBrand", {
        field: "subBrand",
        label: "Sub-brand",
        kind: "text",
      });
    }
    if (isGeneric && !fieldsByKey.has("note")) {
      fieldsByKey.set("note", {
        field: "note",
        label: "Note",
        kind: "text",
      });
    }
    if (isGeneric && !fieldsByKey.has("source")) {
      fieldsByKey.set("source", {
        field: "source",
        label: "Source",
        kind: "text",
      });
    }
    if (isGeneric) {
      fieldsByKey.set("createdById", {
        field: "createdById",
        label: "Created By",
        kind: "id",
      });
      fieldsByKey.set("updatedById", {
        field: "updatedById",
        label: "Updated By",
        kind: "id",
      });
    }
    return [...fieldsByKey.values()];
  }, [
    customFieldByKey,
    genericFieldConfigCatalog,
    isGeneric,
    isTravel,
    isWellness,
    leadColumnCatalog,
    preferredVisibleColumns,
  ]);
  const visibleLeadFilterFieldKeys = useMemo(
    () => leadFilterFieldCatalog?.map((field) => field.field) ?? null,
    [leadFilterFieldCatalog],
  );
  const visibleLeadFilterFieldLabels = useMemo(
    () =>
      leadFilterFieldCatalog
        ? Object.fromEntries(
            leadFilterFieldCatalog
              .filter((field) => field.label)
              .map((field) => [field.field, field.label]),
          )
        : null,
    [leadFilterFieldCatalog],
  );
  useEffect(() => {
    if (
      !leadFilterFieldCatalog?.length ||
      !Array.isArray(visibleLeadFilterFieldKeys)
    )
      return;
    // Assistant-applied filters must remain active even when a user hides the
    // corresponding table column. They are real server filters, not merely
    // values selected in the FilterPanel UI.
    const catalogFields = new Set([
      ...visibleLeadFilterFieldKeys,
      "email",
      "createdAt",
      "webForm",
    ]);
    if (isGeneric) {
      catalogFields.add("callifiedLeadStatus");
      // Generic dashboard drill-downs use the CRM status field directly.
      // Keep it active even when the corresponding table column is hidden.
      catalogFields.add("status");
    }
    setAdvancedFilters((current) => {
      const next = current.filter((filter) => catalogFields.has(filter.field));
      return next.length === current.length ? current : next;
    });
  }, [leadFilterFieldCatalog, visibleLeadFilterFieldKeys, isGeneric]);
  const leadUserColumnDefs = preferredVisibleColumns
    .filter((key) => key !== "name")
    .filter(
      (key) =>
        !isTravel ||
        TRAVEL_LEAD_COLUMN_KEYS.has(key) ||
        customFieldByKey.has(key),
    )
    .filter(
      (key) =>
        (key === "id" && isGeneric) ||
        key === "email" ||
        key === "company" ||
        key === "phone" ||
        (key === "whatsappPhone" && isGeneric) ||
        key === "aiScore" ||
        key === "source" ||
        (key === "lifecycleStage" && isGeneric) ||
        key === "medium" ||
        // Web Form is generic-CRM only (wellness/travel never see it).
        (key === "webForm" && isGeneric) ||
        // Sub-brand is generic+travel — the web-form Sub-brand field
        // writes Contact.subBrand on generic tenants too. (Travel keeps
        // its fixed-extra Sub-brand column; this branch is generic-only
        // so travel never renders it twice.)
        (key === "subBrand" && isGeneric) ||
        key === "tags" ||
        key === "assignedTo" ||
        key === "createdAt" ||
        (isGeneric && (key === "createdBy" || key === "updatedBy")) ||
        // Extended Freshsales-parity set (backend catalog) — plain Contact
        // scalars/derivations, rendered read-only except Job Title.
        key === "status" ||
        key === "title" ||
        key === "firstName" ||
        key === "lastName" ||
        key === "website" ||
        key === "linkedin" ||
        key === "industry" ||
        key === "companySize" ||
        key === "note" ||
        key === "stateCode" ||
        key === "lastUpdated" ||
        // Web-form parity set (same Contact data as the web-form Add-field list).
        key === "firstTouchSource" ||
        key === "lastTouchSource" ||
        (isGeneric &&
          [
            "pageUrl",
            "pageTitle",
            "pageSource",
            "referrerUrl",
            "landingPageUrl",
            "currentDomain",
            "formName",
            "location",
            "utm_source",
            "utm_medium",
            "utm_campaign",
            "utm_id",
            "utm_term",
            "utm_content",
            "gclid",
            "gbraid",
            "wbraid",
            "fbclid",
            "fbc",
            "fbp",
            "campaign_id",
            "adset_id",
            "ad_id",
            "campaign_name",
            "adset_name",
            "ad_name",
            "placement",
            "site_source_name",
            "submittedAt",
            "browser",
            "operatingSystem",
            "deviceType",
          ].includes(key)) ||
        key === "treatmentOfInterest" ||
        key === "birthDate" ||
        key === "anniversary" ||
        key === "gst" ||
        key === "billingStateCode" ||
        (isGeneric &&
          leadColumnKeySet.has(key) &&
          key !== "actions" &&
          !CALLIFIED_LEAD_COLUMN_KEYS.has(key) &&
          ![
            "interestedPlotArea",
            "pickupLocation",
            "plotAssign",
            "overallPickupStatus",
          ].includes(key)) ||
        customFieldByKey.has(key),
    )
    .map((key) => {
      if (key === "id") return { key, label: "Lead ID" };
      if (key === "email") return { key, label: "Email" };
      if (key === "company")
        return { key, label: isTravel ? "School Name" : "Company" };
      if (key === "phone") return { key, label: "Phone" };
      if (key === "whatsappPhone") return { key, label: "WhatsApp Number" };
      if (key === "aiScore") return { key, label: "Lead Score" };
      if (key === "source") return { key, label: "Source" };
      if (key === "lifecycleStage")
        return {
          key,
          label:
            isGeneric && preferredVisibleColumns.includes("status")
              ? "Lifecycle Stage"
              : isGeneric
                ? "Status"
                : "Lifecycle Stage",
        };
      if (key === "medium") return { key, label: "Medium" };
      if (key === "webForm") return { key, label: "Web Form" };
      if (key === "subBrand") return { key, label: "Sub-brand" };
      if (key === "tags") return { key, label: isTravel ? "Travel Tags" : "Tags" };
      if (key === "assignedTo")
        return { key, label: isGeneric ? "Sales owner" : "Assigned To" };
      if (key === "createdAt") return { key, label: "Created" };
      if (key === "createdBy") return { key, label: "Created By" };
      if (key === "updatedBy") return { key, label: "Updated By" };
      if (key === "status") return { key, label: "Status" };
      if (key === "title") return { key, label: "Job Title" };
      if (key === "firstName") return { key, label: "First Name" };
      if (key === "lastName") return { key, label: "Last Name" };
      if (key === "website") return { key, label: "Website URL" };
      if (key === "linkedin") return { key, label: "LinkedIn" };
      if (key === "industry") return { key, label: "Service Type" };
      if (key === "companySize") return { key, label: "No Of Employee" };
      if (key === "note") return { key, label: "Note" };
      if (key === "stateCode") return { key, label: "State" };
      if (key === "lastUpdated") return { key, label: "Last Updated" };
      if (key === "firstTouchSource")
        return { key, label: "First Touch Source" };
      if (key === "lastTouchSource") return { key, label: "Last Touch Source" };
      const trackingLabels = {
        pageUrl: "Page URL",
        pageTitle: "Page Title",
        pageSource: "Page Source",
        referrerUrl: "Referrer URL",
        landingPageUrl: "Landing Page",
        currentDomain: "Current Domain",
        formName: "Form Name",
        location: "Location",
        utm_source: "UTM Source",
        utm_medium: "UTM Medium",
        utm_campaign: "UTM Campaign",
        utm_id: "UTM ID",
        utm_term: "UTM Term",
        utm_content: "UTM Content",
        gclid: "Google Click ID",
        gbraid: "Google Braid ID",
        wbraid: "Google Wbraid ID",
        fbclid: "Meta Click ID",
        fbc: "Meta Click Cookie",
        fbp: "Meta Browser ID",
        campaign_id: "Campaign ID",
        adset_id: "Ad Set ID",
        ad_id: "Ad ID",
        campaign_name: "Campaign Name",
        adset_name: "Ad Set Name",
        ad_name: "Ad Name",
        placement: "Placement",
        site_source_name: "Site Source Name",
        submittedAt: "Submission Timestamp",
        browser: "Browser",
        operatingSystem: "Operating System",
        deviceType: "Device Type",
      };
      if (isGeneric && trackingLabels[key])
        return { key, label: trackingLabels[key] };
      if (key === "treatmentOfInterest")
        return { key, label: "Treatment Of Interest" };
      if (key === "birthDate") return { key, label: "Birth Date" };
      if (key === "anniversary") return { key, label: "Anniversary" };
      if (key === "gst") return { key, label: "GSTIN" };
      if (key === "billingStateCode")
        return { key, label: "Billing State Code" };
      const field = customFieldByKey.get(key);
      const catalogField = leadColumnCatalog.find((column) => column.key === key);
      return {
        key,
        label: field?.label || catalogField?.label || key,
        customField: Boolean(field),
        field,
      };
    });
  const leadFixedExtraColumnDefs = [
    ...(isGeneric
      ? [
          { key: "interestedPlotArea", label: "Interested plot area" },
          { key: "pickupLocation", label: "Pickup location" },
          { key: "plotAssign", label: "Plot Assign" },
          { key: "overallPickupStatus", label: "Overall status" },
          { key: "campaign", label: "Callified Campaign" },
          { key: "callStatus", label: "Callified Status" },
          { key: "callifiedAi", label: "Callified AI call" },
          { key: "callifiedScore", label: "Callified Score" },
        ]
      : []),
    ...(isTravel
      ? [
          { key: "subBrand", label: "Sub-brand" },
          { key: "amount", label: "Amount" },
        ]
      : []),
  ].filter((column) => {
    if (!isGeneric) return true;
    if (CALLIFIED_LEAD_COLUMN_KEYS.has(column.key)) {
      return preferredVisibleColumns.includes(column.key);
    }
    if (
      [
        "interestedPlotArea",
        "pickupLocation",
        "plotAssign",
        "overallPickupStatus",
      ].includes(column.key)
    ) {
      return (
        !Array.isArray(visibleColumns) || visibleColumns.includes(column.key)
      );
    }
    return true;
  });
  const firstCallifiedColumnIndex = preferredVisibleColumns.findIndex((key) =>
    CALLIFIED_LEAD_COLUMN_KEYS.has(key),
  );
  const leadUserColumnsBeforeCallified =
    firstCallifiedColumnIndex < 0
      ? leadUserColumnDefs
      : leadUserColumnDefs.filter(
          (column) =>
            preferredVisibleColumns.indexOf(column.key) <
            firstCallifiedColumnIndex,
        );
  const leadUserColumnsAfterCallified =
    firstCallifiedColumnIndex < 0
      ? []
      : leadUserColumnDefs.filter(
          (column) =>
            preferredVisibleColumns.indexOf(column.key) >
            firstCallifiedColumnIndex,
        );
  const isLeadFixedColumnVisible = (key) =>
    leadFixedExtraColumnDefs.some((column) => column.key === key);
  const getCustomFieldFilterKind = (fieldType) => {
    if (fieldType === "date") return "date";
    if (fieldType === "number") return "number";
    if (fieldType === "checkbox") return "boolean";
    return "text";
  };
  const getHeaderFilterConfig = (column) => {
    if (!column) return null;
    if (column.customField && column.field) {
      return {
        fieldKey: `custom_${column.field.id}`,
        label: column.label,
        kind: getCustomFieldFilterKind(column.field.fieldType),
      };
    }
    switch (column.key) {
      case "name":
        return { fieldKey: "name", label: "Name", kind: "text" };
      case "email":
        return { fieldKey: "email", label: "Email", kind: "text" };
      case "company":
        return {
          fieldKey: "company",
          label: isTravel ? "School Name" : "Company",
          kind: "text",
        };
      case "phone":
        return { fieldKey: "phone", label: "Phone", kind: "text" };
      case "whatsappPhone":
        return {
          fieldKey: "whatsappPhone",
          label: "WhatsApp Number",
          kind: "text",
        };
      case "source":
        return { fieldKey: "source", label: "Source", kind: "text" };
      case "lifecycleStage":
        return {
          fieldKey: isGeneric ? "status" : "lifecycleStageKey",
          label: isGeneric ? "Status" : "Lifecycle Stage",
          kind: "enum",
        };
      case "medium":
        return { fieldKey: "medium", label: "Medium", kind: "text" };
      case "webForm":
        // Generic-only column (never rendered for wellness/travel), so the
        // menu — and this filter entry — is unreachable outside generic.
        return { fieldKey: "webForm", label: "Web Form", kind: "text" };
      case "campaign":
        return {
          fieldKey: "callifiedCampaignId",
          label: "Callified Campaign",
          kind: "id",
        };
      case "callStatus":
        return {
          fieldKey: "callifiedLeadStatus",
          label: "Callified Status",
          kind: "text",
        };
      case "tags":
        return { fieldKey: "tags", label: isTravel ? "Travel Tags" : "Tags", kind: "text" };
      case "aiScore":
        return { fieldKey: "aiScore", label: "Lead Score", kind: "number" };
      case "assignedTo":
        return {
          fieldKey: "assignedToId",
          label: isGeneric ? "Sales owner" : "Assigned To",
          kind: "id",
        };
      case "createdAt":
        return { fieldKey: "createdAt", label: "Created", kind: "date" };
      case "lastUpdated":
        return { fieldKey: "updatedAt", label: "Last Updated", kind: "date" };
      case "firstTouchSource":
        return {
          fieldKey: "firstTouchSource",
          label: "First Touch Source",
          kind: "text",
        };
      case "lastTouchSource":
        return {
          fieldKey: "lastTouchSource",
          label: "Last Touch Source",
          kind: "text",
        };
      case "treatmentOfInterest":
        return {
          fieldKey: "treatmentOfInterest",
          label: "Treatment Of Interest",
          kind: "text",
        };
      case "birthDate":
        return { fieldKey: "birthDate", label: "Birth Date", kind: "date" };
      case "anniversary":
        return { fieldKey: "anniversary", label: "Anniversary", kind: "date" };
      case "gst":
        return { fieldKey: "gst", label: "GSTIN", kind: "text" };
      case "billingStateCode":
        return {
          fieldKey: "billingStateCode",
          label: "Billing State Code",
          kind: "text",
        };
      case "subBrand":
        return { fieldKey: "subBrand", label: "Sub-brand", kind: "text" };
      default:
        return null;
    }
  };
  const closeHeaderMenu = useCallback(() => {
    setHeaderMenuState(null);
    setHeaderMenuSubmenu(null);
    setHeaderMenuSearch("");
  }, []);
  useEffect(() => {
    if (!headerMenuState) return undefined;
    const dismiss = () => closeHeaderMenu();
    const onKey = (event) => {
      if (event.key === "Escape") {
        closeHeaderMenu();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss);
    };
  }, [closeHeaderMenu, headerMenuState]);
  const openHeaderMenu = (column, event) => {
    if (!column || column.key === "select" || column.key === "actions") return;
    const rect = event.currentTarget.getBoundingClientRect();
    setHeaderMenuState({
      key: column.key,
      label: column.label,
      customField: Boolean(column.customField),
      field: column.field || null,
      fixedExtra: leadFixedExtraColumnDefs.some(
        (item) => item.key === column.key,
      ),
      locked: column.key === "name",
      rect: {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      },
    });
    setHeaderMenuSubmenu(null);
    setHeaderMenuSearch("");
  };
  const openHeaderFilter = (column) => {
    const config = getHeaderFilterConfig(column);
    if (!config) return;
    setHeaderFilterRequest(config);
    closeHeaderMenu();
  };
  const openColumnPickerFromMenu = () => {
    window.dispatchEvent(
      new CustomEvent("globuscrm:open-table-column-picker", {
        detail: { tableKey: "leads" },
      }),
    );
    closeHeaderMenu();
  };
  const currentVisibleLeadColumns = useMemo(
    () => preferredVisibleColumns.filter((key) => key !== "name"),
    [preferredVisibleColumns],
  );
  const resolveAllowedVisibleColumns = useCallback(
    (nextVisible) => {
      const allowedKeys = leadColumnKeySet.size
        ? leadColumnKeySet
        : new Set(["name", ...preferredVisibleColumns]);
      const cleanVisible = [];
      const seen = new Set();
      for (const rawKey of Array.isArray(nextVisible) ? nextVisible : []) {
        const key = String(rawKey);
        if (seen.has(key) || !allowedKeys.has(key)) continue;
        seen.add(key);
        cleanVisible.push(key);
      }
      if (!cleanVisible.includes("name")) {
        cleanVisible.unshift("name");
      }
      return cleanVisible;
    },
    [leadColumnKeySet, preferredVisibleColumns],
  );
  const persistVisibleColumns = useCallback(
    async (nextVisible) => {
      if (!supportsColumnCustomization) return nextVisible;
      const cleanVisible = resolveAllowedVisibleColumns(nextVisible);
      const data = await fetchApi("/api/table-column-prefs/leads", {
        method: "PUT",
        body: JSON.stringify({ visible: cleanVisible }),
      });
      const saved = Array.isArray(data?.visible) ? data.visible : cleanVisible;
      setVisibleColumns(saved);
      return saved;
    },
    [supportsColumnCustomization, resolveAllowedVisibleColumns],
  );
  /* Temporarily disabled: table headers no longer reorder columns by drag.
  const reorderLeadColumnsFromHeader = useCallback(
    async (fromKey, toKey) => {
      if (
        !supportsColumnCustomization ||
        !fromKey ||
        fromKey === "name" ||
        fromKey === "actions" ||
        fromKey === toKey
      ) {
        return;
      }
      const current = Array.isArray(visibleColumns)
        ? [...visibleColumns]
        : [
            ...preferredVisibleColumns,
            ...(preferredVisibleColumns.includes("actions") ? [] : ["actions"]),
          ];
      const fromIndex = current.indexOf(fromKey);
      if (fromIndex < 0) return;

      const next = [...current];
      const [moved] = next.splice(fromIndex, 1);
      if (toKey === "name") {
        next.splice(Math.min(1, next.length), 0, moved);
      } else if (toKey === "actions") {
        const actionsIndex = next.indexOf("actions");
        next.splice(actionsIndex < 0 ? next.length : actionsIndex, 0, moved);
      } else {
        const targetIndex = next.indexOf(toKey);
        if (targetIndex < 0) return;
        next.splice(targetIndex, 0, moved);
      }

      try {
        await persistVisibleColumns(next);
      } catch (err) {
        notify.error(err?.message || "Failed to update column order");
      }
    },
    [
      notify,
      persistVisibleColumns,
      preferredVisibleColumns,
      supportsColumnCustomization,
      visibleColumns,
    ],
  );
  const handleLeadHeaderDragStart = (key) => (event) => {
    if (
      !supportsColumnCustomization ||
      key === "name" ||
      key === "actions" ||
      event.target.closest?.("button, input, select, a, [role=separator]")
    ) {
      event.preventDefault();
      return;
    }
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      try {
        event.dataTransfer.setData("text/plain", key);
      } catch (_err) {
        // React state remains the source of truth for browsers/jsdom that
        // reject setting a custom drag payload.
      }
    }
    setDraggedLeadColumnKey(key);
    setDropLeadColumnKey(key);
  };
  const handleLeadHeaderDragOver = (key) => (event) => {
    if (!draggedLeadColumnKey || key === draggedLeadColumnKey) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    setDropLeadColumnKey(key);
  };
  const handleLeadHeaderDrop = (key) => async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const fromKey = draggedLeadColumnKey;
    setDraggedLeadColumnKey(null);
    setDropLeadColumnKey(null);
    if (fromKey && fromKey !== key) {
      await reorderLeadColumnsFromHeader(fromKey, key);
    }
  };
  const handleLeadHeaderDragEnd = () => {
    setDraggedLeadColumnKey(null);
    setDropLeadColumnKey(null);
  };
  */
  const collapseColumn = (columnKey) => {
    setColumnLayout((prev) => ({
      ...prev,
      widths: { ...(prev.widths || {}) },
      collapsed: {
        ...(prev.collapsed || {}),
        [columnKey]: !prev.collapsed?.[columnKey],
      },
    }));
  };
  const addColumnAdjacent = async (targetKey, side, selectedKey) => {
    if (
      !supportsColumnCustomization ||
      !targetKey ||
      !selectedKey ||
      selectedKey === "name"
    )
      return;
    const base =
      targetKey === "name"
        ? ["name", ...currentVisibleLeadColumns]
        : [...currentVisibleLeadColumns];
    const targetIndex = base.indexOf(targetKey);
    if (targetIndex < 0) return;
    const next = base.filter((key) => key !== selectedKey);
    const insertAt = side === "left" ? targetIndex : targetIndex + 1;
    next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, selectedKey);
    try {
      await persistVisibleColumns(next);
      closeHeaderMenu();
      setHeaderMenuSubmenu(null);
    } catch (err) {
      notify.error(err?.message || "Failed to update column order");
    }
  };
  const removeColumnFromTable = async (columnKey) => {
    if (!supportsColumnCustomization || columnKey === "name") return;
    const next = currentVisibleLeadColumns.filter((key) => key !== columnKey);
    try {
      await persistVisibleColumns(next);
      if (sortConfig.key === columnKey) {
        setSortConfig({ key: null, direction: null });
      }
      closeHeaderMenu();
      setHeaderMenuSubmenu(null);
    } catch (err) {
      notify.error(err?.message || "Failed to update column order");
    }
  };
  const renameCustomField = async () => {
    if (!renameFieldState?.id || !renameFieldState?.fieldKey) return;
    const trimmed = String(renameFieldState?.label || "").trim();
    if (!trimmed) {
      notify.error("Label is required");
      return;
    }
    try {
      await fetchApi(`/api/lead-custom-fields/${renameFieldState.id}`, {
        method: "PUT",
        body: JSON.stringify({ label: trimmed }),
      });
      setCustomFieldDefs((prev) =>
        prev.map((field) =>
          field.id === renameFieldState.id
            ? { ...field, label: trimmed }
            : field,
        ),
      );
      setLeadColumnCatalog((prev) =>
        prev.map((column) =>
          column.key === `cf_${renameFieldState.fieldKey}`
            ? { ...column, label: trimmed }
            : column,
        ),
      );
      setRenameFieldState(null);
      closeHeaderMenu();
      await fetchLeads({ background: true });
    } catch (err) {
      notify.error(err?.message || "Failed to rename field");
    }
  };
  const getLeadSortValue = useCallback(
    (lead, key) => {
      if (!lead) return "";
      if (key && key.startsWith("cf_")) {
        const customField = customFieldByKey.get(key);
        return customField
          ? (lead.customFields?.[customField.fieldKey] ?? "")
          : "";
      }
      switch (key) {
        case "name":
          return lead.name || "";
        case "email":
          return lead.email || "";
        case "company":
          return lead.company || "";
        case "phone":
          return lead.phone || "";
        case "whatsappPhone":
          return lead.whatsappPhone || "";
        case "firstName":
          return splitLeadName(lead.name).firstName;
        case "lastName":
          return splitLeadName(lead.name).lastName;
        case "aiScore":
          return Number(lead.aiScore ?? 0);
        case "source":
          return isGeneric ? leadSourceLabel(lead, true) : lead.source || "";
        case "webForm":
          return leadWebFormName(lead);
        case "tags":
          return normalizeLeadTags(lead.tags).join(", ");
        case "assignedTo":
          return lead.assignedTo?.name || lead.assignedTo?.email || "";
        case "createdAt":
          return lead.createdAt ? new Date(lead.createdAt).getTime() : 0;
        case "birthDate":
        case "anniversary":
          return lead[key] ? new Date(lead[key]).getTime() : 0;
        case "campaign": {
          const campaign = callifiedCampaigns.find(
            (c) => String(c.id) === String(lead.callifiedCampaignId),
          );
          return campaign?.name || "";
        }
        case "callStatus":
          return (
            getCallStatusMeta(normalizeCallStatus(lead.callifiedLeadStatus))
              .label || ""
          );
        case "callifiedAi":
          return Number(callifiedSummaries[lead.id]?.callCount || 0);
        case "callifiedScore":
          return Number(callifiedSummaries[lead.id]?.lastScore ?? -1);
        case "subBrand":
          return lead.subBrand || "";
        case "amount": {
          const bv = bookingValueByContact[lead.id];
          if (bv && Number(bv.value) > 0) return Number(bv.value);
          const tmcEntry = tmcPaidByEmail[lead.email];
          if (tmcEntry && Number(tmcEntry.paidTotal) > 0) {
            return Number(tmcEntry.paidTotal);
          }
          const deals = dealsByContact[lead.id] || [];
          return deals.reduce(
            (sum, deal) => sum + (Number(deal.amount) || 0),
            0,
          );
        }
        default:
          return lead[key] ?? "";
      }
    },
    [
      bookingValueByContact,
      callifiedCampaigns,
      callifiedSummaries,
      customFieldByKey,
      dealsByContact,
      isGeneric,
      tmcPaidByEmail,
    ],
  );
  const openRenameField = () => {
    if (!headerMenuState?.customField || !headerMenuState.field) return;
    const field = headerMenuState.field;
    setRenameFieldState({
      id: field.id,
      fieldKey: field.fieldKey,
      label: headerMenuState.label || field.label || "",
    });
  };
  const renderHeaderMenuTrigger = (column) => {
    if (!column || column.key === "select" || column.key === "actions")
      return null;
    const isActive = headerMenuState?.key === column.key;
    return (
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          openHeaderMenu(column, event);
        }}
        aria-haspopup="menu"
        aria-expanded={isActive}
        aria-label={`Open ${column.label} column menu`}
        className="leads-column-menu-trigger"
        title={`Open ${column.label} column menu`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 24,
          height: 24,
          flexShrink: 0,
          padding: 0,
          borderRadius: 6,
          border: "1px solid var(--border-color)",
          background: isActive
            ? "var(--surface-hover)"
            : "var(--surface-color)",
          color: "var(--text-secondary)",
          cursor: "pointer",
        }}
      >
        <ChevronDown size={12} />
      </button>
    );
  };
  // The picker and table both consume this single ordered definition. Older
  // code rendered user, workflow, and Callified columns in separate blocks;
  // that made a valid saved order appear differently in the table.
  const tableColumnCandidates = [
    ...leadUserColumnDefs,
    ...leadFixedExtraColumnDefs,
  ];
  const uniqueTableColumnCandidates = [
    ...new Map(
      tableColumnCandidates.map((column) => [column.key, column]),
    ).values(),
  ];
  const preferredColumnOrder = new Map(
    preferredVisibleColumns.map((key, index) => [key, index]),
  );
  const legacyLeadCellsEnabled = false;
  const genericWorkflowColumnDefs = leadFixedExtraColumnDefs.filter(
    (column) => !CALLIFIED_LEAD_COLUMN_KEYS.has(column.key),
  );
  const genericCallifiedColumnDefs = leadFixedExtraColumnDefs.filter((column) =>
    CALLIFIED_LEAD_COLUMN_KEYS.has(column.key),
  );
  // Generic's definition order must match its header/body render order.
  const tableColumnDefs = isGeneric
    ? [
        { key: "name", label: "Name" },
        ...leadUserColumnsBeforeCallified,
        ...genericWorkflowColumnDefs,
        ...genericCallifiedColumnDefs,
        ...leadUserColumnsAfterCallified,
        { key: "actions", label: "Actions", locked: true },
      ]
    : [
        { key: "name", label: "Name" },
    ...uniqueTableColumnCandidates
      .filter((column) => column.key !== "name" && column.key !== "actions")
      .sort((left, right) => {
        const leftIndex = preferredColumnOrder.has(left.key)
          ? preferredColumnOrder.get(left.key)
          : Number.MAX_SAFE_INTEGER;
        const rightIndex = preferredColumnOrder.has(right.key)
          ? preferredColumnOrder.get(right.key)
          : Number.MAX_SAFE_INTEGER;
        return leftIndex - rightIndex;
      }),
        { key: "actions", label: "Actions", locked: true },
      ];
  const leadExportColumnOptionsByKey = new Map();
  tableColumnDefs
    .filter((column) => column.key !== "actions")
    .forEach((column) => {
      leadExportColumnOptionsByKey.set(String(column.key), {
        ...column,
        shownInTable: true,
      });
    });
  [...leadColumnCatalog, ...customFieldDefs.map((field) => ({
    key: `cf_${field.fieldKey}`,
    label: field.label,
  }))].forEach((column) => {
    const key = String(column.key || "");
    if (!key || key === "actions" || leadExportColumnOptionsByKey.has(key)) return;
    leadExportColumnOptionsByKey.set(key, {
      ...column,
      key,
      shownInTable: false,
    });
  });
  const leadExportColumnOptions = [...leadExportColumnOptionsByKey.values()];
  const genericRowEditFields = isGeneric && editing
    ? [
        ...Object.entries(GENERIC_ROW_EDIT_FIELD_CONFIG).flatMap(([key, config]) => {
          const formKey = config.formKey || key;
          let value = editing[formKey];
          if (formKey === "tags") value = normalizeLeadTags(editing.tags);
          if (formKey === "assignedToId") value = editing.assignedToId;
          if (formKey === "status") value = editing.status;
          if (formKey === "firstName") value = splitLeadName(editing.name).firstName;
          if (formKey === "lastName") value = splitLeadName(editing.name).lastName;
          if (formKey === "note") {
            value = (editing.activities || []).some(
              (activity) => activity.type === "Note" && activity.description,
            ) || editing.note || editing.description;
          }
          if (formKey === "callifiedCampaignId") value = editing.callifiedCampaignId;
          if (formKey === "callifiedLeadStatus") value = editing.callifiedLeadStatus;
          const hasValue = value !== null && value !== undefined && value !== ""
            && (!Array.isArray(value) || value.length > 0);
          return hasValue ? [{ key, formKey, label: config.label, type: config.type }] : [];
        }),
        ...customFieldDefs.flatMap((field) => {
          const value = editing.customFields?.[field.fieldKey];
          const hasValue = value !== null && value !== undefined && value !== ""
            && (!Array.isArray(value) || value.length > 0);
          return hasValue
            ? [{
                key: `cf_${field.fieldKey}`,
                label: field.label,
                type: "custom",
                customField: field,
              }]
            : [];
        }),
      ]
    : [];
  const genericRowEditCustomKeys = new Set(
    genericRowEditFields
      .filter((field) => field.type === "custom")
      .map((field) => `custom:${field.customField.fieldKey}`),
  );
  // Generic, Travel, and Wellness use a fixed Name pane beside the
  // horizontally scrollable columns.
  const leadsFrozenColumnDefs = usesSplitLeadTableLayout
    ? tableColumnDefs.filter((column) => column.key === "name")
    : [];
  const leadsScrollableColumnDefs = usesSplitLeadTableLayout
    ? tableColumnDefs.filter((column) => column.key !== "name")
    : tableColumnDefs;
  const leadsFrozenTableWidth = leadsFrozenColumnDefs.reduce(
    (sum, column) => sum + getColumnWidth(column.key),
    0,
  );
  const leadsScrollableTableWidth = leadsScrollableColumnDefs.reduce(
    (sum, column) => sum + getColumnWidth(column.key),
    0,
  );
  const leadsScrollableTableBaseWidth = leadsScrollableColumnDefs.reduce(
    (sum, column) => sum + getColumnDefaultWidth(column.key),
    0,
  );
  // Keep the scroll pane wide enough to preserve the scroll position when a
  // column is shrunk. Without this floor, dragging a column left can make
  // the pane contract and hide the neighbor to the left until the
  // width is restored.
  const leadsScrollableTableMinWidth = `${Math.max(
    leadsScrollableTableWidth,
    leadsScrollableTableBaseWidth,
  )}px`;
  const savedGenericNameWidth = Number(columnLayout.widths?.name);
  const leadsFrozenTableWidthCss = isWellness
    ? `${getColumnWidth("name")}px`
    : usesSplitLeadTableLayout
      ? columnLayout.genericNameWidthUserSet &&
        Number.isFinite(savedGenericNameWidth) &&
        savedGenericNameWidth > 0
        ? `${Math.min(Math.max(savedGenericNameWidth, 320), 1400)}px`
        : "clamp(320px, 22%, 380px)"
      : `${leadsFrozenTableWidth}px`;
  const leadsTableClassName = isTravel
    ? "leads-table leads-table--compact leads-table--travel-generic"
    : isGeneric || isWellness
      ? "leads-table leads-table--compact"
      : "leads-table";
  const phoneColumnOffset = leadUserColumnDefs.findIndex(
    (column) => column.key === "phone",
  );
  const phoneColumnIndex =
    phoneColumnOffset < 0
      ? -1
      : phoneColumnOffset + (usesSplitLeadTableLayout ? 0 : 1);
  const emailColumnOffset = leadUserColumnDefs.findIndex(
    (column) => column.key === "email",
  );
  const emailColumnIndex =
    emailColumnOffset < 0
      ? -1
      : emailColumnOffset + (usesSplitLeadTableLayout ? 0 : 1);
  useLayoutEffect(() => {
    const table = leadsScrollableTableRef.current;
    if (!table || phoneColumnIndex < 0 || columnLayout.collapsed?.phone) return;
    let overflowWidth = 0;
    const rowsById = new Map(
      Array.from(table.querySelectorAll("tbody tr[data-lead-row-id]")).map(
        (row) => [row.dataset.leadRowId, row],
      ),
    );
    for (const lead of leads) {
      const row = rowsById.get(String(lead.id));
      const cell = row?.cells[phoneColumnIndex];
      const value = cell?.querySelector(".inline-cell-editor-display > span");
      if (value) {
        overflowWidth = Math.max(
          overflowWidth,
          value.scrollWidth - value.clientWidth,
        );
      }
    }
    if (overflowWidth <= 0) return;
    setColumnLayout((current) => {
      const currentWidth = Math.max(
        autoFitLeadColumnWidths.phone,
        Number(current.widths?.phone) || 0,
      );
      const requiredWidth = Math.ceil(currentWidth + overflowWidth + 4);
      if (requiredWidth <= currentWidth) return current;
      return {
        ...current,
        widths: { ...current.widths, phone: requiredWidth },
      };
    });
  }, [
    leads,
    phoneColumnIndex,
    autoFitLeadColumnWidths.phone,
    columnLayout.widths?.phone,
    columnLayout.collapsed?.phone,
  ]);
  useLayoutEffect(() => {
    const table = leadsScrollableTableRef.current;
    if (
      !isGeneric ||
      !table ||
      emailColumnIndex < 0 ||
      columnLayout.collapsed?.email
    ) {
      return;
    }
    let overflowWidth = 0;
    const rowsById = new Map(
      Array.from(table.querySelectorAll("tbody tr[data-lead-row-id]")).map(
        (row) => [row.dataset.leadRowId, row],
      ),
    );
    for (const lead of leads) {
      const row = rowsById.get(String(lead.id));
      const cell = row?.cells[emailColumnIndex];
      const value = cell?.querySelector(".inline-cell-editor-display > span");
      if (value) {
        overflowWidth = Math.max(
          overflowWidth,
          value.scrollWidth - value.clientWidth,
        );
      }
    }
    if (overflowWidth <= 0) return;
    setColumnLayout((current) => {
      const currentWidth = Math.max(
        autoFitLeadColumnWidths.email,
        Number(current.widths?.email) || 0,
      );
      const requiredWidth = Math.ceil(currentWidth + overflowWidth + 4);
      if (requiredWidth <= currentWidth) return current;
      return {
        ...current,
        widths: { ...current.widths, email: requiredWidth },
      };
    });
  }, [
    isGeneric,
    leads,
    emailColumnIndex,
    autoFitLeadColumnWidths.email,
    columnLayout.widths?.email,
    columnLayout.collapsed?.email,
  ]);
  // Vertical-specific split-table layouts keep Name frozen beside the scroll pane.
  const leadsRowSyncEnabled = leadsFrozenColumnDefs.length > 0;
  const syncTablePairHeight = useCallback((leftRow, rightRow) => {
    if (!leftRow || !rightRow) return;
    // Measure the rows at their current density instead of reusing a height
    // written by a previous layout pass. Otherwise a formerly tall status
    // cell can permanently inflate both sides of the split table.
    leftRow.style.height = "";
    rightRow.style.height = "";
    const height = Math.max(
      Math.ceil(leftRow.getBoundingClientRect().height),
      Math.ceil(rightRow.getBoundingClientRect().height),
    );
    const nextHeight = `${height}px`;
    if (leftRow.style.height !== nextHeight) {
      leftRow.style.height = nextHeight;
    }
    if (rightRow.style.height !== nextHeight) {
      rightRow.style.height = nextHeight;
    }
  }, []);
  const syncSplitTableRowHeights = useCallback(() => {
    if (!leadsRowSyncEnabled) return;
    const frozenTable = leadsFrozenTableRef.current;
    const scrollableTable = leadsScrollableTableRef.current;
    if (!frozenTable || !scrollableTable) return;

    const frozenHeaderRow = frozenTable.querySelector("thead tr");
    const scrollHeaderRow = scrollableTable.querySelector("thead tr");
    const frozenRows = Array.from(frozenTable.querySelectorAll("tbody tr"));
    const scrollRows = Array.from(scrollableTable.querySelectorAll("tbody tr"));
    if (
      frozenRows.length === 0 ||
      frozenRows.length !== scrollRows.length ||
      !frozenHeaderRow ||
      !scrollHeaderRow
    ) {
      return;
    }

    syncTablePairHeight(frozenHeaderRow, scrollHeaderRow);
    const scrollRowsByLeadId = new Map(
      scrollRows
        .map((row) => [row.dataset.leadRowId, row])
        .filter(([leadId]) => leadId),
    );
    const rowPairs = frozenRows
      .map((frozenRow, index) => {
        const scrollRow =
          (frozenRow.dataset.leadRowId &&
            scrollRowsByLeadId.get(frozenRow.dataset.leadRowId)) ||
          scrollRows[index];
        return [frozenRow, scrollRow];
      })
      .filter(([, scrollRow]) => scrollRow);

    const densityTable = frozenTable.closest(
      ".leads-split-table--density-compact, .leads-split-table--density-comfortable",
    );
    if (densityTable) {
      // Each lead is rendered in two separate tables. Measure its two halves
      // without their previous inline heights, then give both the height the
      // taller half actually needs. A fixed upper limit left their borders
      // out of line whenever one cell needed more than that limit.
      rowPairs.forEach(([frozenRow, scrollRow]) => {
        frozenRow.style.height = "";
        scrollRow.style.height = "";
      });
      const isCompact = densityTable.classList.contains(
        "leads-split-table--density-compact",
      );
      const minimumHeight = isCompact ? 40 : 52;
      const fallbackMaximumHeight = isCompact ? 48 : 64;
      const naturalHeight = (row) =>
        Math.max(
          row.offsetHeight,
          Math.min(
            Math.ceil(row.getBoundingClientRect().height),
            fallbackMaximumHeight,
          ),
        );
      const rowHeights = rowPairs.map(([frozenRow, scrollRow]) =>
        Math.max(
          minimumHeight,
          naturalHeight(frozenRow),
          naturalHeight(scrollRow),
        ),
      );
      rowPairs.forEach(([frozenRow, scrollRow], index) => {
        const nextHeight = `${rowHeights[index]}px`;
        frozenRow.style.height = nextHeight;
        scrollRow.style.height = nextHeight;
      });
      return;
    }

    rowPairs.forEach(([frozenRow, scrollRow]) => {
      syncTablePairHeight(frozenRow, scrollRow);
    });
  }, [leadsRowSyncEnabled, syncTablePairHeight]);
  const genericHeaderSyncEnabled = isGeneric;
  const genericHeaderSyncSignature = genericHeaderSyncEnabled
    ? tableColumnDefs
        .map((column) => `${column.key}:${column.label}`)
        .join("::")
    : "";
  const syncGenericHeaderHeight = useCallback(() => {
    if (!genericHeaderSyncEnabled) return;
    const frozenTable = leadsFrozenTableRef.current;
    const scrollableTable = leadsScrollableTableRef.current;
    if (!frozenTable || !scrollableTable) return;

    const frozenHeaderRow = frozenTable.querySelector("thead tr");
    const scrollHeaderRow = scrollableTable.querySelector("thead tr");
    syncTablePairHeight(frozenHeaderRow, scrollHeaderRow);
  }, [genericHeaderSyncEnabled, syncTablePairHeight]);

  const leadDetailPath = (lead) => {
    if (isTravel) return `/travel/leads/${lead.id}`;
    return `/leads/${lead.id}`;
  };

  const leadDetailPathWithListState = (lead) => {
    const path = leadDetailPath(lead);
    if (!isGeneric && !isTravel) return path;
    const query = isTravel
      ? new URLSearchParams(location.search)
      : new URLSearchParams();
    query.set("page", String(Math.max(1, leadsPage + 1)));
    query.set("limit", String(currentLeadsPageSize));
    return `${path}?${query.toString()}`;
  };

  const leadTagOptions = Array.from(
    new Set([
      ...leadTagCatalog,
      ...leads.flatMap((lead) => normalizeLeadTags(lead.tags)),
    ]),
  ).sort((a, b) => a.localeCompare(b));

  const handleCreateLeadTag = async (name, color) => {
    const created = await fetchApi("/api/contacts/tags", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color }),
    });
    const createdName = cleanLeadTagInput(created?.name || name);
    const createdColor = /^#[0-9a-f]{6}$/i.test(String(created?.color || ""))
      ? String(created.color).toLowerCase()
      : color;
    setLeadTagCatalog((previous) => {
      if (previous.some((tag) => tag.toLowerCase() === createdName.toLowerCase())) {
        return previous;
      }
      return [...previous, createdName].sort((left, right) => left.localeCompare(right));
    });
    setLeadTagColors((previous) => ({
      ...previous,
      [createdName.toLowerCase()]: createdColor,
    }));
    return { name: createdName, color: createdColor };
  };

  const updateLeadInlineValue = async (lead, field, rawValue) => {
    let value = typeof rawValue === "string" ? rawValue.trim() : rawValue;
    if (field === "tags") {
      value = normalizeLeadTags(rawValue);
      if (value.length > LEAD_TAG_LIMIT) {
        notify.error(`A lead can have at most ${LEAD_TAG_LIMIT} tags`);
        throw new Error("Too many tags");
      }
      for (const tag of value) {
        if (CONTROL_CHAR_RE.test(tag)) {
          notify.error("Tags contain invalid control characters");
          throw new Error("Invalid tags");
        }
        if (stripDangerousTags(tag).stripped) {
          notify.error("HTML markup is not allowed in tags");
          throw new Error("HTML markup is not allowed");
        }
        if (tag.length > LEAD_TAG_MAX_LENGTH) {
          notify.error(
            `Each tag must be ${LEAD_TAG_MAX_LENGTH} characters or less`,
          );
          throw new Error("Tag too long");
        }
      }
    }
    if (field === "name" && !value) {
      notify.error("Name is required");
      throw new Error("Name is required");
    }
    if (isGeneric && field === "name" && !LEAD_NAME_RE.test(String(value))) {
      notify.error("Name can contain letters and spaces only");
      throw new Error("Invalid name");
    }
    const phoneError = field === "phone"
      ? isGeneric
        ? validateGenericCrmInlinePhone(value)
        : isTravel
          ? validateTravelLeadPhone(value)
          : ""
      : "";
    if (phoneError) {
      notify.error(phoneError);
      if (isTravel) return false;
      throw new Error("Invalid phone number");
    }
    if (isTravel && field === "company") {
      const schoolNameError = validateTravelSchoolName(value);
      if (schoolNameError) {
        notify.error(schoolNameError);
        return false;
      }
    }
    if (isGeneric && field === "companySize") {
      const employeeCount = Number(value);
      if (
        String(value).trim() !== "" &&
        Number.isFinite(employeeCount) &&
        employeeCount < 0
      ) {
        notify.error("Number of employees cannot be negative");
        return false;
      }
    }
    if (typeof value === "string" && CONTROL_CHAR_RE.test(value)) {
      notify.error(`${field} contains invalid control characters`);
      throw new Error("Invalid control characters");
    }
    const limit = FIELD_LIMITS[field];
    if (limit && String(value || "").length > limit) {
      notify.error(`${field} is too long. Maximum ${limit} characters.`);
      throw new Error("Field too long");
    }
    const inlineEmailError =
      isGeneric && field === "email"
        ? getGenericInlineEmailError(value)
        : "";
    if (inlineEmailError) {
      notify.error(inlineEmailError);
      return false;
    }
    if (typeof value === "string") {
      const stripped = stripDangerousTags(value);
      if (stripped.stripped) {
        notify.error("HTML markup is not allowed in inline edits");
        throw new Error("HTML markup is not allowed");
      }
    }

    const updatedLead = await fetchApi(`/api/contacts/${lead.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [field]: value }),
    });
    setLeads((prev) =>
      prev.map((row) =>
        row.id === lead.id
          ? {
              ...row,
              [field]: value,
              updatedAt: updatedLead?.updatedAt || row.updatedAt,
            }
          : row,
      ),
    );
    setPreviewLead((current) =>
      current?.id === lead.id
        ? {
            ...current,
            [field]: value,
            updatedAt: updatedLead?.updatedAt || current.updatedAt,
          }
        : current,
    );
    if (field === "tags" && Array.isArray(value)) {
      setLeadTagCatalog((prev) => {
        const seen = new Set(prev.map((tag) => tag.toLowerCase()));
        const next = [...prev];
        for (const tag of value) {
          if (seen.has(tag.toLowerCase())) continue;
          seen.add(tag.toLowerCase());
          next.push(tag);
        }
        next.sort((a, b) => a.localeCompare(b));
        return next;
      });
    }
    notify.success("Lead updated");
  };

  const handleDeleteLeadTag = async (lead, rawTag) => {
    const tag = cleanLeadTagInput(rawTag);
    if (!tag) return false;
    const ok = await notify.confirm({
      title: "Delete saved tag?",
      message: `Delete "${tag}" from every lead in this pipeline? This removes the saved tag from all matching leads and cannot be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
      destructive: true,
    });
    if (!ok) return false;

    try {
      const result = await fetchApi("/api/contacts/tags", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tag, status: "Lead" }),
      });
      const tagKey = tag.toLowerCase();
      setLeadTagCatalog((prev) =>
        prev.filter((current) => current.toLowerCase() !== tagKey),
      );
      setLeads((prev) =>
        prev.map((row) => {
          const nextTags = removeLeadTagFromList(row.tags, tagKey);
          return nextTags ? { ...row, tags: nextTags } : row;
        }),
      );
      setPreviewLead((current) => {
        if (!current) return current;
        const nextTags = removeLeadTagFromList(current.tags, tagKey);
        return nextTags ? { ...current, tags: nextTags } : current;
      });
      notify.success(
        `Deleted "${tag}" from ${result?.updatedContacts ?? 0} lead${(result?.updatedContacts ?? 0) === 1 ? "" : "s"}`,
      );
      return true;
    } catch (err) {
      notify.error(err?.body?.error || err?.message || "Failed to delete tag");
      return false;
    }
  };

  const filteredLeads = isGeneric
    ? leads
    : leads.filter((lead) => {
        if (
          !matchesSource(
            isGeneric ? leadSourceLabel(lead, true) : lead.source,
            sourceFilter,
          )
        )
          return false;
        if (isTravel && subBrandFilter && lead.subBrand !== subBrandFilter)
          return false;
        if (isTravel && !leadMatchesStage(lead)) return false;
        if (
          isGeneric &&
          campaignFilter &&
          String(lead.callifiedCampaignId) !== String(campaignFilter)
        )
          return false;
        if (
          isGeneric &&
          leadStatusFilter &&
          normalizeCallStatus(lead.callifiedLeadStatus) !== leadStatusFilter
        )
          return false;
        if (assigneeFilter) {
          if (assigneeFilter === "unassigned") {
            if (lead.assignedToId) return false;
          } else if (String(lead.assignedToId) !== String(assigneeFilter)) {
            return false;
          }
        }
        const term = searchTerm.trim().toLowerCase();
        if (!term) return true;
        const campaign = callifiedCampaigns.find(
          (c) => String(c.id) === String(lead.callifiedCampaignId),
        );
        return [
          lead.name,
          lead.email,
          lead.company,
          lead.phone,
          isGeneric ? leadSourceLabel(lead, true) : lead.source,
          normalizeLeadTags(lead.tags).join(" "),
          lead.assignedTo?.name,
          lead.assignedTo?.email,
          campaign?.name,
          lead.callifiedLeadStatus,
        ].some((value) =>
          String(value || "")
            .toLowerCase()
            .includes(term),
        );
      });
  const sortedLeads = useMemo(() => {
    // Generic CRM sorting is global and therefore performed by the API.
    // Re-sorting a single 25-row page locally would make cross-page ordering
    // misleading even when every individual page looked correct.
    if (isGeneric) return filteredLeads;
    if (!sortConfig.key || !sortConfig.direction) return filteredLeads;
    const direction = sortConfig.direction === "desc" ? -1 : 1;
    const collator = new Intl.Collator(undefined, {
      numeric: true,
      sensitivity: "base",
    });
    return [...filteredLeads].sort((a, b) => {
      const aValue = getLeadSortValue(a, sortConfig.key);
      const bValue = getLeadSortValue(b, sortConfig.key);
      const aNull = aValue === null || aValue === undefined || aValue === "";
      const bNull = bValue === null || bValue === undefined || bValue === "";
      if (aNull && bNull) return 0;
      if (aNull) return 1;
      if (bNull) return -1;
      if (typeof aValue === "number" && typeof bValue === "number") {
        return (aValue - bValue) * direction;
      }
      return collator.compare(String(aValue), String(bValue)) * direction;
    });
  }, [
    filteredLeads,
    getLeadSortValue,
    isGeneric,
    sortConfig.direction,
    sortConfig.key,
  ]);

  /* eslint-disable react-hooks/exhaustive-deps */
  // Batch-load Callified call summaries for visible leads (counts + last score).
  useEffect(() => {
    if (!isGeneric || !callifiedConfigured || filteredLeads.length === 0) {
      setCallifiedSummaries({});
      return;
    }
    let cancelled = false;
    const ids = filteredLeads.map((l) => l.id).slice(0, 100);
    fetchApi(`/api/callified/leads/call-summary?contactIds=${ids.join(",")}`, { silent: true })
      .then((d) => {
        if (cancelled) return;
        setCallifiedSummaries(d?.summaries || {});
      })
      .catch(() => {
        if (cancelled) return;
        setCallifiedSummaries({});
      });
    return () => {
      cancelled = true;
    };
  }, [isGeneric, callifiedConfigured, filteredLeads.map((l) => l.id).join(",")]);
  /* eslint-enable react-hooks/exhaustive-deps */

  const qualifiedAssignmentLeadKey = filteredLeads
    .map((l) => `${l.id}:${l.callifiedLeadStatus}:${l.assignedToId}`)
    .join(",");

  // Safety net: any Qualified lead that is unassigned (or assigned to a user outside
  // the active ADMIN/MANAGER/USER pool used by the round-robin picker) should be
  // round-robin assigned. This catches existing Qualified leads, manually-overridden
  // Qualified leads, and cases where the classify-time assignment missed.
  useEffect(() => {
    if (!isGeneric || staff.length === 0 || filteredLeads.length === 0) return;
    const assignableStaffIds = new Set(
      staff
        .filter(
          (s) =>
            ["ADMIN", "MANAGER", "USER"].includes(s.role) && !s.deactivatedAt,
        )
        .map((s) => String(s.id)),
    );
    const qualifiedUnassigned = filteredLeads.filter(
      (l) =>
        normalizeCallStatus(l.callifiedLeadStatus) === CALL_STATUS.QUALIFIED &&
        (!l.assignedToId || !assignableStaffIds.has(String(l.assignedToId))),
    );
    if (qualifiedUnassigned.length === 0) return;

    let cancelled = false;
    const run = async () => {
      let assignedCount = 0;
      for (const lead of qualifiedUnassigned) {
        if (cancelled) return;
        try {
          const result = await fetchApi(
            `/api/callified/leads/${lead.id}/ensure-hot-assigned`,
            { method: "POST" },
          );
          if (result?.assignedToId) {
            assignedCount += 1;
            setLeads((prev) =>
              prev.map((l) =>
                l.id === lead.id
                  ? {
                      ...l,
                      assignedToId: result.assignedToId,
                      assignedTo: result.assignedTo,
                    }
                  : l,
              ),
            );
          }
        } catch (e) {
          console.error(
            `[leads] ensure-qualified-assigned ${lead.id} failed:`,
            e?.body || e?.message,
          );
        }
      }
      if (assignedCount > 0) {
        notify.success(`Auto-assigned ${assignedCount} qualified lead(s)`);
      }
      // Refresh once at the end so the round-robin pointer and relations are consistent.
      fetchLeads({ background: true });
    };

    const timeout = setTimeout(run, 600);
    return () => {
      cancelled = true;
      clearTimeout(timeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGeneric, staff.length, qualifiedAssignmentLeadKey]);

  const leadsPageCount = Math.max(
    1,
    isGeneric
      ? leadPagination.totalPages
      : Math.ceil(sortedLeads.length / leadsPageSize),
  );
  const leadsPageSizeOptions = isGeneric
    ? GENERIC_LEADS_PAGE_SIZE_OPTIONS
    : LEADS_PAGE_SIZE_OPTIONS;
  const currentLeadsPageSize = isGeneric ? genericLeadsPageSize : leadsPageSize;
  const hasCustomLeadsPageSize =
    !leadsPageSizeOptions.includes(currentLeadsPageSize);
  const pageSizeSelectValue =
    customLeadsPageSizeOpen || hasCustomLeadsPageSize
      ? "custom"
      : String(currentLeadsPageSize);
  const currentLeadsPage = Math.min(leadsPage, leadsPageCount - 1);
  useEffect(() => {
    if (!isTravel || loading || leadsPage === currentLeadsPage) return;
    setLeadsPage(currentLeadsPage);
  }, [currentLeadsPage, isTravel, leadsPage, loading]);
  const pageStart =
    sortedLeads.length === 0
      ? 0
      : isGeneric
        ? currentLeadsPage * genericLeadsPageSize + 1
        : currentLeadsPage * leadsPageSize + 1;
  const pageEnd =
    sortedLeads.length === 0
      ? 0
      : Math.min(
          isGeneric ? leadPagination.total : sortedLeads.length,
          pageStart + sortedLeads.length - 1,
        );
  const paginatedLeads = isGeneric
    ? sortedLeads
    : sortedLeads.slice(
        currentLeadsPage * leadsPageSize,
        currentLeadsPage * leadsPageSize + leadsPageSize,
      );
  const emailGroupKey = useCallback((lead) => `${auth?.tenant?.id || lead.tenantId}:${String(lead.email).toLowerCase()}`, [auth?.tenant?.id]);
  const emailGroupIds = (lead) => [lead.id, ...(lead.emailGroupChildren || []).map((child) => child.id)].map(String);
  const openDuplicateManagement = async () => {
    if (duplicateActionBusy) return;
    setDuplicateActionBusy(true);
    try {
      const groups = [];
      let page = 1;
      let totalPages = 1;
      do {
        const data = await fetchApi(`/api/contacts?status=Lead&includeCrmStatuses=true&duplicateOnly=1&groupEmail=1&page=${page}&limit=500`, { silent: true });
        if (data?.duplicateOnly !== true) throw new Error("Duplicate filtering is unavailable. Restart the local backend and try again.");
        groups.push(...(data.data || []).filter((lead) => lead.emailGroupChildren?.length > 0));
        totalPages = Number(data.totalPages) || 1;
        page += 1;
      } while (page <= totalPages);
      setDuplicateGroups(groups);
    } catch (error) {
      notify.error(error?.body?.error || error?.message || "Failed to load duplicate groups");
    } finally {
      setDuplicateActionBusy(false);
    }
  };
  const handleDuplicateGroupAction = async (action) => {
    const groups = duplicateGroups || [];
    const secondaryIds = groups.flatMap((lead) => lead.emailGroupChildren.map((child) => child.id));
    if (!secondaryIds.length || duplicateActionBusy) return;
    const merge = action === "merge";
    const ok = await notify.confirm({
      title: merge ? "Merge all duplicate leads?" : "Delete all duplicate leads?",
      message: merge
        ? `Merge ${secondaryIds.length} duplicate leads across ${groups.length} groups? Each group's parent lead will be kept. History will move to the kept leads, and this cannot be undone from this page.`
        : `Move ${secondaryIds.length} duplicate leads across ${groups.length} groups to Lead Trash? Each group's parent lead will be kept.`,
      confirmText: merge ? "Merge all" : "Delete all duplicates",
      cancelText: "Cancel",
      destructive: true,
    });
    if (!ok) return;
    setDuplicateActionBusy(true);
    let mergedGroups = 0;
    try {
      if (merge) {
        for (const lead of groups) {
          await fetchApi("/api/contacts/merge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ primaryId: lead.id, secondaryIds: lead.emailGroupChildren.map((child) => child.id) }),
          });
          mergedGroups += 1;
        }
      } else {
        await runLeadBatches("/api/contacts/bulk-delete", "DELETE", secondaryIds, {}, setBulkProgress);
      }
      setExpandedEmailGroups(new Set());
      setDuplicateGroups(null);
      notify.success(merge ? "Duplicate leads merged" : "Duplicate leads moved to Lead Trash");
      if (!merge) await fetchLeads({ background: true });
    } catch (error) {
      notify.error(mergedGroups
        ? `${mergedGroups} group${mergedGroups === 1 ? "" : "s"} merged before the next group failed. Refresh the duplicate list before retrying.`
        : error?.body?.error || error?.message || `Failed to ${action} duplicate leads`);
    } finally {
      if (mergedGroups) {
        setDuplicateGroups(null);
        await fetchLeads({ background: true });
      }
      setDuplicateActionBusy(false);
      setBulkProgress(null);
    }
  };
  const markEmailGroupSeen = (lead) => {
    const next = { ...seenEmailGroups, [emailGroupKey(lead)]: emailGroupIds(lead) };
    setSeenEmailGroups(next);
    try { localStorage.setItem('generic-lead-seen-email-groups', JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  };
  useEffect(() => {
    if (!isGeneric) return;
    const missing = paginatedLeads.filter((lead) => lead.emailGroupChildren?.length > 0 && !Array.isArray(seenEmailGroups[emailGroupKey(lead)]));
    if (!missing.length) return;
    const next = { ...seenEmailGroups };
    missing.forEach((lead) => { next[emailGroupKey(lead)] = emailGroupIds(lead); });
    setSeenEmailGroups(next);
    try { localStorage.setItem('generic-lead-seen-email-groups', JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  }, [isGeneric, paginatedLeads, seenEmailGroups, emailGroupKey]);
  const leadTableRows = isGeneric
    ? paginatedLeads.flatMap((lead) => [
        { lead, child: false },
        ...(expandedEmailGroups.has(lead.id)
          ? (lead.emailGroupChildren || []).map((child) => ({ lead: child, child: true }))
          : []),
      ])
    : paginatedLeads.map((lead) => ({ lead, child: false }));
  const leadsTableState = {
    searchTerm,
    nameStartsWith,
    sourceFilter,
    subBrandFilter,
    stageFilter,
    campaignFilter,
    leadStatusFilter,
    assigneeFilter,
    scoreMin,
    scoreMax,
    advancedFilters,
    sortConfig,
    leadTableDensity,
    pageIndex: isGeneric ? leadsPage : currentLeadsPage,
    pageSize: currentLeadsPageSize,
  };
  const inheritedLeadNavigationState =
    location.state && typeof location.state === "object" ? location.state : {};
  const {
    focusTags: _staleFocusTags,
    ...leadNavigationStateWithoutTagFocus
  } = inheritedLeadNavigationState;
  const leadListNavigationState = {
    ...leadNavigationStateWithoutTagFocus,
    returnTo: buildLeadsListPath(
      location.search,
      isGeneric ? leadsPage : currentLeadsPage,
      currentLeadsPageSize,
    ),
    leadsListState: {
      // Use the requested page rather than the display-clamped page. During
      // the short window while the next API page is loading, the server's
      // previous total can temporarily clamp the display to page one.
      pageIndex: isGeneric ? leadsPage : currentLeadsPage,
      pageSize: currentLeadsPageSize,
    },
    leadsTableState,
  };
  const leadFullDetailNavigationState = {
    ...leadListNavigationState,
    openFullPage: true,
  };
  const rememberLeadListState = () => {
    if ((!isGeneric && !isTravel) || typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(
        leadsPaginationStorageKey,
        JSON.stringify({
          ...leadListNavigationState.leadsListState,
          returnTo: leadListNavigationState.returnTo,
          tableState: leadsTableState,
        }),
      );
    } catch {
      // The URL and router state remain the primary handoff when storage is unavailable.
    }
  };
  const openLeadDetail = (lead) => {
    rememberLeadListState();
    navigate(leadDetailPathWithListState(lead), {
      state: isGeneric
        ? leadListNavigationState
        : leadFullDetailNavigationState,
    });
  };
  const openGenericLeadTags = (lead) => {
    rememberLeadListState();
    navigate(leadDetailPathWithListState(lead), {
      state: {
        ...leadListNavigationState,
        focusTags: true,
      },
    });
  };
  const openGenericLeadNoteComposer = (lead) => {
    setTableNoteLead(lead);
  };
  const openGenericLeadNotesDetail = (lead, noteId) => {
    rememberLeadListState();
    navigate(leadDetailPathWithListState(lead), {
      state: {
        ...leadListNavigationState,
        ...(noteId != null ? { highlightNoteId: noteId } : {}),
      },
    });
  };
  useEffect(() => {
    if (!tableNoteLead || !tableNoteEditorRef.current) return;
    tableNoteEditorRef.current.innerHTML = "";
    tableNoteEditorRef.current.focus();
  }, [tableNoteLead]);

  const formatTableNote = (command, value = null) => {
    tableNoteEditorRef.current?.focus();
    if (typeof document.execCommand === "function") {
      document.execCommand(command, false, value);
    }
  };

  const rememberTableNoteSelection = () => {
    const editor = tableNoteEditorRef.current;
    const selection = window.getSelection?.();
    if (!editor || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    const container = range.commonAncestorContainer.nodeType === Node.TEXT_NODE
      ? range.commonAncestorContainer.parentNode
      : range.commonAncestorContainer;
    if (container && editor.contains(container)) {
      tableNoteSelectionRef.current = range.cloneRange();
    }
  };

  const openTableNoteImagePicker = (event) => {
    // Keep the contentEditable caret alive while the native file picker opens.
    event.preventDefault();
    rememberTableNoteSelection();
    tableNoteImageInputRef.current?.click();
  };

  const handleTableNotePaste = (event) => {
    event.preventDefault();
    const clipboard = event.clipboardData;
    const pasted = clipboard?.getData("text/html") || clipboard?.getData("text/plain") || "";
    formatTableNote("insertHTML", sanitizeRichTextHtml(pasted));
  };

  const handleTableNoteImage = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !file.type.startsWith("image/")) return;
    setTableNoteImageUploading(true);
    try {
      const formData = new FormData();
      formData.append("image", file, file.name);
      formData.append("purpose", "generic-crm-note");
      const uploaded = await fetchApi("/api/uploads/image", {
        method: "POST",
        body: formData,
      });
      if (!uploaded?.url) throw new Error("Image upload returned no URL");
      const editor = tableNoteEditorRef.current;
      if (!editor) return;
      editor.focus();
      const selection = window.getSelection?.();
      const savedRange = tableNoteSelectionRef.current;
      if (selection && savedRange) {
        selection.removeAllRanges();
        selection.addRange(savedRange);
      }
      const imageCount = editor.querySelectorAll("img").length;
      if (typeof document.execCommand === "function") {
        document.execCommand("insertImage", false, uploaded.url);
      }
      // Some browsers reject insertImage after returning from a native picker.
      // Still show the selected image instead of silently doing nothing.
      if (editor.querySelectorAll("img").length === imageCount) {
        const image = document.createElement("img");
        image.src = uploaded.url;
        image.alt = file.name || "Selected image";
        editor.appendChild(image);
      }
      tableNoteSelectionRef.current = null;
    } catch (error) {
      notify.error(error?.body?.error || error?.message || "Failed to upload image");
    } finally {
      setTableNoteImageUploading(false);
    }
  };

  const saveTableNote = async () => {
    if (!tableNoteLead || tableNoteSaving) return;
    const html = sanitizeRichTextHtml(tableNoteEditorRef.current?.innerHTML || "");
    const text = tableNoteEditorRef.current?.innerText?.trim()
      || tableNoteEditorRef.current?.textContent?.trim()
      || "";
    if (!text && !html.includes("<img")) {
      notify.error("Enter a note before saving");
      return;
    }
    setTableNoteSaving(true);
    try {
      const result = await fetchApi(`/api/contacts/${tableNoteLead.id}/activities`, {
        method: "POST",
        body: JSON.stringify({
          type: "Note",
          description: html,
          richDescriptionBase64: encodeRichTextHtml(html),
        }),
      });
      const activity = {
        ...result,
        type: result?.type || "Note",
        description: result?.description || html,
        createdAt: result?.createdAt || new Date().toISOString(),
      };
      setLeads((current) => current.map((row) => row.id === tableNoteLead.id
        ? { ...row, activities: [activity, ...(row.activities || [])] }
        : row));
      notify.success("Note added");
      setTableNoteLead(null);
    } catch (error) {
      notify.error(error?.body?.error || error?.message || "Failed to add note");
    } finally {
      setTableNoteSaving(false);
    }
  };
  const handleLeadViewAction = (lead) => {
    if (isGeneric) {
      openLeadDetail(lead);
      return;
    }
    openLeadDetail(lead);
  };
  useEffect(() => {
    if (
      !isGeneric ||
      !Number.isInteger(focusedCallifiedLeadId) ||
      focusedCallifiedLeadId <= 0 ||
      loading
    )
      return;
    const cell = document.querySelector(
      `[data-callified-ai-lead-id="${focusedCallifiedLeadId}"]`,
    );
    if (typeof cell?.scrollIntoView === "function") {
      cell.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "center",
      });
    }
  }, [focusedCallifiedLeadId, isGeneric, loading, paginatedLeads]);
  const visibleSelectedLeadCount = paginatedLeads.reduce(
    (count, lead) => count + (selectedLeadIds.has(lead.id) ? 1 : 0),
    0,
  );
  const allVisibleLeadsSelected =
    paginatedLeads.length > 0 &&
    visibleSelectedLeadCount === paginatedLeads.length;
  const someVisibleLeadsSelected =
    visibleSelectedLeadCount > 0 && !allVisibleLeadsSelected;
  const leadsRowSyncSignature = leadsRowSyncEnabled
    ? paginatedLeads
        .map((lead) =>
          [
            lead.id,
            lead.name,
            lead.email,
            lead.company,
            lead.phone,
            lead.source,
            Array.isArray(lead.tags)
              ? lead.tags.join(",")
              : String(lead.tags || ""),
            lead.assignedToId ?? "",
            lead.createdAt ?? "",
            lead.subBrand ?? "",
            lead.aiScore ?? "",
            lead.status ?? "",
            lead.callifiedLeadStatus ?? "",
            lead.callifiedCampaignId ?? "",
          ].join("|"),
        )
        .concat(
          isGeneric
            ? `::${genericHeaderSyncSignature}::${JSON.stringify(columnLayout)}`
            : "",
          isGeneric ? leadTableDensity : "",
        )
    : "";

  useLayoutEffect(() => {
    if (!leadsRowSyncEnabled) return undefined;
    const frozenTable = leadsFrozenTableRef.current;
    const scrollableTable = leadsScrollableTableRef.current;
    if (!frozenTable || !scrollableTable) return undefined;
    syncSplitTableRowHeights();
    let frameId = null;
    const syncAfterLayout = () => {
      if (frameId !== null) return;
      if (typeof window.requestAnimationFrame !== "function") {
        syncSplitTableRowHeights();
        return;
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        syncSplitTableRowHeights();
      });
    };
    let resizeObserver;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(syncAfterLayout);
      [frozenTable, scrollableTable].forEach((table) => {
        resizeObserver.observe(table);
        table
          .querySelectorAll("thead tr, tbody tr")
          .forEach((row) => resizeObserver.observe(row));
      });
    }
    syncAfterLayout();
    return () => {
      if (
        frameId !== null &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(frameId);
      }
      resizeObserver?.disconnect();
      frozenTable?.querySelectorAll("thead tr, tbody tr").forEach((row) => {
        row.style.height = "";
      });
      scrollableTable?.querySelectorAll("thead tr, tbody tr").forEach((row) => {
        row.style.height = "";
      });
    };
  }, [leadsRowSyncEnabled, leadsRowSyncSignature, syncSplitTableRowHeights]);

  useLayoutEffect(() => {
    if (!genericHeaderSyncEnabled) return undefined;
    const frozenTable = leadsFrozenTableRef.current;
    const scrollableTable = leadsScrollableTableRef.current;
    if (!frozenTable || !scrollableTable) return undefined;
    syncGenericHeaderHeight();
    return () => {
      frozenTable?.querySelectorAll("thead tr").forEach((row) => {
        row.style.height = "";
      });
      scrollableTable?.querySelectorAll("thead tr").forEach((row) => {
        row.style.height = "";
      });
    };
  }, [
    genericHeaderSyncEnabled,
    genericHeaderSyncSignature,
    syncGenericHeaderHeight,
  ]);

  const changeLeadsPage = (nextPageIndex) => {
    const clampedIndex = Math.max(
      0,
      Math.min(Number(nextPageIndex) || 0, leadsPageCount - 1),
    );
    if (isTravel) {
      setDrillParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          next.set("page", String(clampedIndex + 1));
          next.set("limit", String(currentLeadsPageSize));
          return next;
        },
        { replace: false },
      );
    }
    setLeadsPage(clampedIndex);
  };

  const goToLeadsPage = () => {
    const nextPage = Number(pageInput);
    if (!Number.isFinite(nextPage) || nextPage < 1) {
      changeLeadsPage(0);
      setPageInput("1");
      return;
    }
    const clampedPage = Math.min(nextPage, leadsPageCount);
    changeLeadsPage(clampedPage - 1);
    setPageInput(String(clampedPage));
  };

  const applyCustomLeadsPageSize = (event) => {
    event.preventDefault();
    const nextPageSize = Number(customLeadsPageSizeDraft);
    if (
      !Number.isInteger(nextPageSize) ||
      nextPageSize < 1 ||
      nextPageSize > MAX_LEADS_PAGE_SIZE
    ) {
      setCustomLeadsPageSizeError(
        `Enter a whole number between 1 and ${MAX_LEADS_PAGE_SIZE}.`,
      );
      return;
    }
    if (isGeneric) {
      setGenericLeadsPageSize(nextPageSize);
    } else {
      setLeadsPageSize(nextPageSize);
    }
    setLeadsPage(0);
    setCustomLeadsPageSizeError("");
    setCustomLeadsPageSizeOpen(false);
  };

  useEffect(() => {
    setPageInput(String(currentLeadsPage + 1));
  }, [currentLeadsPage]);
  // Generic + Travel Lead custom fields render the right input
  // widget per admin-defined field type (Settings > Lead Fields). Shared
  // between the Create and Edit forms; each caller passes its own
  // `values`/`onChange` so this stays a pure render helper with no state
  // of its own.
  const renderCustomFieldInputs = (
    values,
    onChange,
    visibleFieldKeys = null,
    requiredFieldKeys = null,
  ) => {
    if (!supportsLeadCustomFields || customFieldDefs.length === 0) return null;
    return customFieldDefs
      .filter(
        (field) =>
          !visibleFieldKeys || visibleFieldKeys.has(`custom:${field.fieldKey}`),
      )
      .map((f) => {
        const value = values?.[f.fieldKey] ?? "";
        const handle = (v) => onChange(f.fieldKey, v);
        const label = f.label;
        const isRequired = requiredFieldKeys
          ? requiredFieldKeys.has(`custom:${f.fieldKey}`)
          : f.isRequired;
        const inputId = `lead-custom-field-${f.id}`;
        const placeholder = isRequired
          ? `${f.placeholder || label} *`
          : f.placeholder || `${label} (optional)`;
        const fieldLabel = (
          <>
            {label}
            {isRequired && (
              <span
                aria-hidden="true"
                className="required-mark"
                style={{
                  color: "var(--danger-color, #ef4444)",
                  marginLeft: "0.2rem",
                }}
              >
                *
              </span>
            )}
          </>
        );
        const titleAttr = f.tooltip ? { title: f.tooltip } : {};

        if (f.fieldType === "checkbox") {
          return (
            <label
              key={f.id}
              style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
              {...titleAttr}
            >
              <input
                type="checkbox"
                checked={Boolean(value)}
                required={isRequired}
                onChange={(e) => handle(e.target.checked)}
              />
              {fieldLabel}
            </label>
          );
        }

        if (f.fieldType === "dropdown" || f.fieldType === "radio") {
          return (
            <div key={f.id} {...titleAttr}>
              <label htmlFor={inputId} style={createLeadFieldLabelStyle}>
                {fieldLabel}
              </label>
              <select
                id={inputId}
                className="input-field"
                required={isRequired}
                value={value}
                onChange={(e) => handle(e.target.value)}
              >
                <option value="">{placeholder}</option>
                {(f.options || []).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </div>
          );
        }

        if (f.fieldType === "multiselect") {
          const selected = Array.isArray(value) ? value : value ? [value] : [];
          return (
            <div
              key={f.id}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.4rem",
              }}
              {...titleAttr}
            >
              {fieldLabel}
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
                {(f.options || []).map((opt) => (
                  <label
                    key={opt}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.3rem",
                      fontSize: "0.8rem",
                      padding: "0.2rem 0.5rem",
                      borderRadius: 6,
                      border: "1px solid var(--border-color)",
                      background: "var(--surface-color)",
                      cursor: "pointer",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selected.includes(opt)}
                      required={isRequired && selected.length === 0}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...selected, opt]
                          : selected.filter((s) => s !== opt);
                        handle(next);
                      }}
                    />
                    {opt}
                  </label>
                ))}
              </div>
            </div>
          );
        }

        if (f.fieldType === "textarea") {
          return (
            <div key={f.id} {...titleAttr}>
              <label htmlFor={inputId} style={createLeadFieldLabelStyle}>
                {fieldLabel}
              </label>
              <textarea
                id={inputId}
                className="input-field"
                required={isRequired}
                value={value}
                placeholder={placeholder}
                maxLength={2000}
                rows={3}
                onChange={(e) => handle(e.target.value)}
                style={{ padding: "0.45rem", fontSize: "0.85rem" }}
              />
            </div>
          );
        }

        const inputType =
          f.fieldType === "date"
            ? "date"
            : f.fieldType === "number"
              ? "number"
              : f.fieldType === "url"
                ? "url"
                : "text";
        return (
          <div key={f.id} {...titleAttr}>
            <label htmlFor={inputId} style={createLeadFieldLabelStyle}>
              {fieldLabel}
            </label>
            <input
              id={inputId}
              type={inputType}
              className="input-field"
              required={isRequired}
              value={value}
              placeholder={placeholder}
              onChange={(e) => handle(e.target.value)}
              style={{ padding: "0.45rem", fontSize: "0.85rem" }}
            />
          </div>
        );
      });
  };

  const activeSearchTerm = searchTerm.trim();
  const totalLeadCount = isGeneric ? leadPagination.leadTotal : leads.length;
  const leadsSummary = activeSearchTerm
    ? `${filteredLeads.length} of ${totalLeadCount} leads match "${activeSearchTerm}"`
    : `${totalLeadCount} leads in pipeline`;
  const getHeaderCellStyle = (key, extra = {}) => ({
    padding: "1rem",
    color: "var(--text-secondary)",
    fontWeight: "500",
    fontSize: "0.875rem",
    verticalAlign: "middle",
    overflow: "hidden",
    position: "relative",
    ...extra,
  });
  const getBodyCellStyle = (key, extra = {}) => ({
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    padding: "1rem",
    ...extra,
  });
  const renderColumnHeaderCell = (
    key,
    label,
    extra = {},
    cellProps = {},
    controls = null,
    leadingControls = null,
  ) => {
    const locked = key === "select" || key === "actions";
    const { key: headerKey, ...restCellProps } = cellProps;
    // Header drag-to-reorder is disabled here; saved order still comes from
    // Customize table and resizing/menu interactions remain active.
    return (
      <th
        key={headerKey}
        {...restCellProps}
        data-column-header={key}
        style={getHeaderCellStyle(key, extra)}
        aria-label={`${label} column`}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
            gap: key === "name" && leadingControls ? "0.8rem" : "0.5rem",
            minWidth: 0,
          }}
        >
          {leadingControls}
          <span
            title={isGeneric ? label : undefined}
            style={{
              flex: 1,
              minWidth: isGeneric ? 0 : undefined,
              overflow: isGeneric ? "visible" : "hidden",
              textOverflow: isGeneric ? "clip" : "ellipsis",
              // Generic CRM: narrow columns truncate with … instead of
              // wrapping onto a second line; hover reveals the full name
              // via title. Other verticals keep the wrapping behavior.
              whiteSpace: "normal",
              lineHeight: 1.2,
            }}
          >
            {label}
          </span>
          {controls && (
            <span style={{ display: "inline-flex", flexShrink: 0 }}>
              {controls}
            </span>
          )}
        </div>
        {!locked && (
          <span
            role="separator"
            aria-label={`Resize ${label} column`}
            aria-orientation="vertical"
            title={`Drag to resize ${label}`}
            onMouseDown={(e) => startColumnResize(key, e)}
            style={{
              position: "absolute",
              top: 0,
              right: 0,
              width: 8,
              height: "100%",
              cursor: "col-resize",
              touchAction: "none",
              borderRight: "2px solid transparent",
            }}
          />
        )}
      </th>
    );
  };
  const renderBuiltInLeadCell = ({
    lead,
    field,
    label,
    value,
    type,
    options,
    extraStyle = {},
    renderValue,
    required = false,
    disableTruncation = false,
    onSave = updateLeadInlineValue,
    onEdit,
    className,
    alwaysSelect = false,
    editable = true,
  }) => (
    <td
      className={className}
      style={getBodyCellStyle(field, extraStyle)}
      onClick={(e) => e.stopPropagation()}
    >
      <BuiltInInlineCellEditor
        lead={lead}
        field={field}
        label={label}
        value={value}
        type={type}
        options={options}
        onSave={onSave}
        onEdit={onEdit}
        renderValue={renderValue}
        required={required}
        editOnDisplayClick={editable && canLeadUpdate}
        showEditButton={editable && canLeadUpdate}
        disableTruncation={disableTruncation}
        alwaysSelect={alwaysSelect}
        retainCurrentOption={isGeneric && field === 'status'}
        validateValue={isTravel && field === "phone"
          ? validateTravelLeadPhone
          : isTravel && field === "company"
            ? validateTravelSchoolName
            : undefined}
      />
    </td>
  );
  const renderLeadUserHeaderCell = (column) => {
    if (!column) return null;
    return renderColumnHeaderCell(
      column.key,
      column.label,
      { paddingRight: "2rem" },
      column.customField
        ? {
            key: column.field?.id || column.key,
            className: "leads-custom-field-col",
          }
        : {},
      renderHeaderMenuTrigger(column),
    );
  };
  const renderLeadColumnHeaderCell = (column) => {
    if (!column || (isGeneric && column.key === "name")) return null;
    if (column.key === "name") {
      return renderColumnHeaderCell(
        "name",
        "Name",
        { paddingRight: "2rem" },
        {},
        renderHeaderMenuTrigger({ key: "name", label: "Name" }),
        canLeadBulkActions ? (
          <input
            type="checkbox"
            checked={allVisibleLeadsSelected}
            ref={(input) => {
              if (input) input.indeterminate = someVisibleLeadsSelected;
            }}
            onChange={toggleSelectAll}
            onClick={(e) => e.stopPropagation()}
            aria-label="Select all leads"
            className="leads-selection-checkbox"
          />
        ) : null,
      );
    }
    if (column.key === "actions") {
      return renderColumnHeaderCell("actions", "Actions", {
        padding: "1rem 0.5rem",
        whiteSpace: "nowrap",
      });
    }
    if (leadUserColumnDefs.some((item) => item.key === column.key)) {
      return renderLeadUserHeaderCell(column);
    }
    const genericSpacing = {
      interestedPlotArea: { paddingRight: "1rem" },
      pickupLocation: { paddingRight: "1.5rem" },
      plotAssign: { paddingRight: "1rem" },
      overallPickupStatus: { paddingRight: "1rem", paddingLeft: "1.5rem" },
    };
    const isWorkflowColumn = [
      "interestedPlotArea",
      "pickupLocation",
      "plotAssign",
      "overallPickupStatus",
    ].includes(column.key);
    return renderColumnHeaderCell(
      column.key,
      column.label,
      {
        paddingRight: "2rem",
        ...(isGeneric ? genericSpacing[column.key] || {} : {}),
      },
      { key: column.key },
      isWorkflowColumn ? null : renderHeaderMenuTrigger(column),
    );
  };
  const renderLeadUserBodyCell = (lead, column) => {
    if (column.customField) {
      const field = column.field;
      const raw = lead.customFields?.[field.fieldKey];
      return (
        <td
          key={field.id}
          className="leads-custom-field-col"
          style={getBodyCellStyle(`cf_${field.fieldKey}`, {
            color: "var(--text-secondary)",
            fontSize: "0.875rem",
          })}
          onClick={(e) => e.stopPropagation()}
        >
          <InlineCellEditor
            contactId={lead.id}
            field={field}
            value={raw}
            readOnly={!canLeadUpdate}
            onSaved={(newValue, updatedAt) => {
              setLeads((prev) =>
                prev.map((l) =>
                  l.id === lead.id
                    ? {
                        ...l,
                        customFields: {
                          ...(l.customFields || {}),
                          [field.fieldKey]: newValue,
                        },
                        updatedAt: updatedAt || l.updatedAt,
                      }
                    : l,
                ),
              );
            }}
          />
        </td>
      );
    }
    const trackingKeys = [
      "pageUrl",
      "pageTitle",
      "pageSource",
      "referrerUrl",
      "landingPageUrl",
      "currentDomain",
      "formName",
      "location",
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_id",
      "utm_term",
      "utm_content",
      "gclid",
      "gbraid",
      "wbraid",
      "fbclid",
      "fbc",
      "fbp",
      "campaign_id",
      "adset_id",
      "ad_id",
      "campaign_name",
      "adset_name",
      "ad_name",
      "placement",
      "site_source_name",
      "submittedAt",
      "browser",
      "operatingSystem",
      "deviceType",
    ];
    if (isGeneric && trackingKeys.includes(column.key)) {
      const metadata = leadTrackingMetadata(lead);
      const aliasValue =
        column.key === "landingPageUrl"
          ? metadata.landing_page
          : column.key === "referrerUrl"
            ? metadata.referrer
            : "";
      const value =
        metadata[column.key] ||
        aliasValue ||
        (column.key === "submittedAt"
          ? lead?.webFormSubmissions?.[0]?.submittedAt
          : "");
      return (
        <td
          style={getBodyCellStyle(column.key, {
            color: "var(--text-secondary)",
            fontSize: "0.875rem",
          })}
          title={value || undefined}
        >
          {value ? String(value) : "—"}
        </td>
      );
    }
    switch (column.key) {
      case "id":
        return (
          <td
            style={getBodyCellStyle("id", {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            onClick={(event) => event.stopPropagation()}
          >
            {lead.id}
          </td>
        );
      case "email":
        return renderBuiltInLeadCell({
          lead,
          field: "email",
          label: "Email",
          value: lead.email,
          type: "email",
          renderValue: isGeneric
            ? (email) => {
                const emailError = getGenericInlineEmailError(email);
                return emailError ? (
                  <span
                    title={emailError}
                    aria-label={`${email}. Invalid email: ${emailError}`}
                    style={{ display: "inline-flex", alignItems: "center", gap: 5, color: "var(--danger-color, #dc2626)" }}
                  >
                    <span>{email}</span>
                    <span style={{ fontSize: ".65rem", fontWeight: 700, whiteSpace: "nowrap" }}>
                      Invalid email
                    </span>
                  </span>
                ) : (
                  email
                );
              }
            : null,
          disableTruncation: isGeneric,
          extraStyle: isGeneric
            ? {
                color: "var(--text-secondary)",
                overflow: "visible",
                whiteSpace: "nowrap",
              }
            : { color: "var(--text-secondary)" },
        });
      case "company":
        return renderBuiltInLeadCell({
          lead,
          field: "company",
          label: isTravel ? "School Name" : "Company",
          value: lead.company,
          extraStyle: {
            color: "var(--text-secondary)",
            ...(isTravel ? { overflow: "visible", whiteSpace: "normal" } : {}),
          },
        });
      case "phone":
        return renderBuiltInLeadCell({
          lead,
          field: "phone",
          label: "Phone",
          value: lead.phone,
          type: "tel",
          disableTruncation: true,
          extraStyle: {
            color: "var(--text-secondary)",
            fontSize: "0.875rem",
            ...(isTravel ? { overflow: "visible", whiteSpace: "normal" } : {}),
          },
        });
      case "whatsappPhone":
        return (
          <td
            style={getBodyCellStyle("whatsappPhone", {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={lead.whatsappPhone || undefined}
            onClick={(e) => e.stopPropagation()}
          >
            {lead.whatsappPhone || "—"}
          </td>
        );
      case "aiScore":
        return (
          <td style={getBodyCellStyle("aiScore")}>
            <span
              style={{
                padding: "0.25rem 0.75rem",
                borderRadius: "999px",
                fontSize: "0.75rem",
                fontWeight: "bold",
                backgroundColor:
                  lead.aiScore > 75
                    ? "rgba(16, 185, 129, 0.1)"
                    : lead.aiScore > 40
                      ? "rgba(245, 158, 11, 0.1)"
                      : "rgba(239, 68, 68, 0.1)",
                color:
                  lead.aiScore > 75
                    ? "var(--success-color)"
                    : lead.aiScore > 40
                      ? "var(--warning-color)"
                      : "#ef4444",
              }}
            >
              {lead.aiScore}/100
            </span>
          </td>
        );
      case "source":
        return renderBuiltInLeadCell({
          lead,
          field: "source",
          label: "Source",
          value: leadSourceLabel(lead, isGeneric),
          type: "select",
          options: sourceFilterOptions,
          className: "leads-source-col",
          editable: !isGeneric,
          renderValue: (displayValue) => (
            <span
              className="leads-source-badge"
              style={sourceBadgeStyle}
              title={displayValue || "Source"}
            >
              {displayValue}
            </span>
          ),
        });
      case "medium": {
        // Web-form Medium — free-text Contact scalar, inline-editable.
        // Kept separate from Source (Source=Website, Medium=Google).
        return renderBuiltInLeadCell({
          lead,
          field: "medium",
          label: "Medium",
          value: lead.medium,
          extraStyle: { color: "var(--text-secondary)" },
          renderValue: (displayValue) =>
            displayValue ? String(displayValue) : "",
        });
      }
      case "webForm": {
        // Read-only: which web form this lead came through (generic only).
        const formName = leadWebFormName(lead);
        return (
          <td
            style={getBodyCellStyle("webForm", {
              color: formName ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={formName || undefined}
            onClick={(e) => e.stopPropagation()}
          >
            <span
              style={{
                display: "block",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {formName || "—"}
            </span>
          </td>
        );
      }
      case "subBrand": {
        // Web-form Sub-brand — free-text Contact scalar, inline-editable
        // like the other web-form parity columns (industry, stateCode…).
        return renderBuiltInLeadCell({
          lead,
          field: "subBrand",
          label: "Sub-brand",
          value: lead.subBrand,
          extraStyle: { color: "var(--text-secondary)" },
          renderValue: (displayValue) =>
            displayValue ? String(displayValue) : "",
        });
      }
      case "tags":
        return (
          <td
            style={getBodyCellStyle("tags", { overflow: "visible" })}
            onClick={(e) => e.stopPropagation()}
          >
            <LeadTagsCell
              lead={lead}
              options={leadTagOptions}
              onSave={updateLeadInlineValue}
              onCreateTag={isGeneric ? handleCreateLeadTag : undefined}
              onDeleteTag={handleDeleteLeadTag}
              onMore={isGeneric ? openGenericLeadTags : undefined}
              compact={isGeneric}
              canEdit={canLeadUpdate}
              genericCrm={isGeneric}
              labelForTag={isTravel ? travelTagLabel : undefined}
              colorForTag={isGeneric ? (tag) => leadTagColors[tag.toLowerCase()] || fallbackTagColor(tag) : undefined}
            />
          </td>
        );
      case "assignedTo":
        return (
          <td
            className="leads-assigned-col"
            style={getBodyCellStyle("assignedTo")}
            onClick={(e) => e.stopPropagation()}
          >
            {canAssignLead && (isAdmin || isTravel || isGeneric) ? (
              <div className="leads-assignee-control">
                {isGeneric && (
                  <span className="leads-assignee-display" aria-hidden="true">
                    <span>{lead.assignedToId
                      ? staffOptionLabel(assignableStaff(lead).find((member) => String(member.id) === String(lead.assignedToId)) || {
                          ...lead.assignedTo,
                          name: lead.assignedTo?.name || lead.assignedTo?.email || `Staff #${lead.assignedToId}`,
                        })
                      : "Unassigned"}</span>
                    <ChevronDown size={14} />
                  </span>
                )}
                <select
                  className="input-field"
                  value={lead.assignedToId || ""}
                  onChange={(e) => handleAssign(lead.id, e.target.value)}
                  style={{
                    width: "100%",
                    minWidth: 0,
                    boxSizing: "border-box",
                    padding: "0.375rem 0.5rem",
                    fontSize: "0.8rem",
                    background: "var(--input-bg)",
                  }}
                  aria-label={`Assign ${lead.name || "lead"} to staff`}
                >
                  <option value="">Unassigned</option>
                  {lead.assignedToId &&
                    !assignableStaff(lead).some(
                      (s) => String(s.id) === String(lead.assignedToId),
                    ) && (
                      <option value={lead.assignedToId}>
                        {lead.assignedTo?.name ||
                          lead.assignedTo?.email ||
                          `Staff #${lead.assignedToId}`}
                      </option>
                    )}
                  {assignableStaff(lead).map((s) => (
                    <option key={s.id} value={s.id}>
                      {staffOptionLabel(s)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <span
                style={{
                  fontSize: "0.875rem",
                  color: lead.assignedToId
                    ? "var(--text-primary)"
                    : "var(--text-secondary)",
                }}
              >
                {lead.assignedTo?.name ||
                  lead.assignedTo?.email ||
                  "Unassigned"}
              </span>
            )}
          </td>
        );
      case "createdAt":
        return (
          <td
            style={getBodyCellStyle("createdAt", {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
          >
            {isGeneric
              ? formatGenericCrmDateTime(lead.createdAt, retryTimezone)
              : formatDate(lead.createdAt)}
          </td>
        );
      case "createdBy":
      case "updatedBy": {
        const actor = column.key === "createdBy" ? lead.createdBy : lead.updatedBy;
        const value = actor?.name || actor?.email || "—";
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: actor ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={actor?.email || value}
          >
            {value}
          </td>
        );
      }
      case "lifecycleStage": {
        const configuredStage = isGeneric
          ? genericLifecycleOptions.find(
              (option) => option.id === lead.lifecycleStageKey,
            )
          : null;
        const lifecycleOptions =
          isGeneric && genericLifecycleOptions.length
            ? genericLifecycleOptions
            : ["Lead", "Prospect", "Customer", "Churned", "Junk"].map(
                (status) => ({ id: status, label: status, status }),
              );
        // Lifecycle stage — inline-editable dropdown, pill display.
        return renderBuiltInLeadCell({
          lead,
          field: "status",
          label: isGeneric ? "Status" : "Lifecycle Stage",
          // Generic CRM Status is the backend Contact.status field. It is
          // intentionally independent from lifecycleStageKey.
          value: isGeneric
            ? genericLeadStatuses.value(lead.status)
            : (configuredStage?.label || lead.status || "Lead"),
          type: "select",
          alwaysSelect: isGeneric && canLeadUpdate,
          options: isGeneric ? genericLeadStatuses.options : lifecycleOptions.map((option) => option.label),
          renderValue: (displayValue) => (
            <span style={sourceBadgeStyle}>
              {isGeneric ? genericLeadStatuses.label(displayValue) : displayValue || ""}
            </span>
          ),
          onSave: async (row, _field, selectedLabel) => {
            const option = lifecycleOptions.find(
              (item) => item.label === selectedLabel,
            );
            if (!isGeneric && !option) return;
            if (isGeneric) {
              const updated = await fetchApi(`/api/contacts/${row.id}`, {
                method: "PATCH",
                body: JSON.stringify({ status: selectedLabel }),
              });
              setLeads((current) =>
                current.map((item) => item.id === row.id ? { ...item, ...updated } : item),
              );
              return;
            }
            const updated = await fetchApi(`/api/contacts/${row.id}`, {
              method: "PATCH",
              body: JSON.stringify({ status: option.status }),
            });
            setLeads((current) =>
              current.map((item) =>
                item.id === row.id ? { ...item, ...updated } : item,
              ),
            );
          },
        });
      }
      case "status":
        return renderBuiltInLeadCell({
          lead,
          field: "status",
          label: "Status",
          value: isGeneric
            ? genericLeadStatuses.value(lead.status)
            : (lead.status || "Lead"),
          type: "select",
          alwaysSelect: isGeneric && canLeadUpdate,
          options: isGeneric
            ? genericLeadStatuses.options
            : ["Lead", "Prospect", "Customer", "Churned", "Junk"],
          renderValue: (displayValue) => (
            <span style={sourceBadgeStyle}>
              {isGeneric ? genericLeadStatuses.label(displayValue) : displayValue || ""}
            </span>
          ),
        });
      case "title":
        return renderBuiltInLeadCell({
          lead,
          field: "title",
          label: "Job Title",
          value: lead.title,
          extraStyle: { color: "var(--text-secondary)" },
        });
      case "firstName":
      case "lastName": {
        // Derived from Contact.name — editing a part rewrites the full name.
        const { firstName, lastName } = splitLeadName(lead.name);
        const isFirst = column.key === "firstName";
        return renderBuiltInLeadCell({
          lead,
          field: column.key,
          label: isFirst ? "First Name" : "Last Name",
          value: isFirst ? firstName : lastName,
          extraStyle: {
            color: (isFirst ? firstName : lastName)
              ? "var(--text-primary)"
              : "var(--text-secondary)",
          },
          renderValue: (displayValue) =>
            displayValue ? String(displayValue) : "",
          onSave: async (row, _field, part) => {
            if (isGeneric && isFirst && /\s/.test(part)) {
              notify.error("First Name must contain one name only. Enter additional names in Last Name.");
              return false;
            }
            const current = splitLeadName(row.name);
            const next = isFirst
              ? [part, current.lastName].filter(Boolean).join(" ")
              : [current.firstName, part].filter(Boolean).join(" ");
            return updateLeadInlineValue(row, "name", next.trim() || row.name);
          },
        });
      }
      case "website":
      case "linkedin": {
        if (column.key === "website" && isGeneric) {
          const raw = String(lead.website || "").trim();
          const href = raw
            ? /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
              ? raw
              : `https://${raw}`
            : "";
          return renderBuiltInLeadCell({
            lead,
            field: "website",
            label: "Website URL",
            value: lead.website,
            extraStyle: { color: "var(--text-secondary)" },
            renderValue: () =>
              href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  style={{ color: "var(--accent-color)" }}
                >
                  {raw}
                </a>
              ) : (
                "—"
              ),
          });
        }
        if (column.key === "website" && !isGeneric) {
          const rawWebsite = String(lead.website || "").trim();
          const hrefWebsite = rawWebsite
            ? /^[a-z][a-z0-9+.-]*:\/\//i.test(rawWebsite)
              ? rawWebsite
              : `https://${rawWebsite}`
            : "";
          return (
            <td
              style={getBodyCellStyle(column.key, {
                color: "var(--text-secondary)",
                fontSize: "0.875rem",
              })}
              title={rawWebsite || undefined}
              onClick={(e) => e.stopPropagation()}
            >
              {hrefWebsite ? (
                <a
                  href={hrefWebsite}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  style={{ color: "var(--accent-color)" }}
                >
                  {rawWebsite}
                </a>
              ) : (
                "—"
              )}
            </td>
          );
        }
        if (column.key === "linkedin") {
          const rawLinkedin = String(lead.linkedin || "").trim();
          const hrefLinkedin = rawLinkedin
            ? /^[a-z][a-z0-9+.-]*:\/\//i.test(rawLinkedin)
              ? rawLinkedin
              : `https://${rawLinkedin}`
            : "";
          return renderBuiltInLeadCell({
            lead,
            field: "linkedin",
            label: "LinkedIn",
            value: lead.linkedin,
            extraStyle: { color: "var(--text-secondary)" },
            renderValue: () =>
              hrefLinkedin ? (
                <a
                  href={hrefLinkedin}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  style={{ color: "var(--accent-color)" }}
                >
                  {rawLinkedin}
                </a>
              ) : (
                ""
              ),
          });
        }
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
          >
            {lead.website || "—"}
          </td>
        );
      }
      // Read-only link cell — prepends https:// when the stored value
      // has no scheme so the anchor actually navigates.
      /* const raw = String(lead[column.key] || "").trim();
        const href = raw ? (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`) : "";
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={raw || undefined}
            onClick={(e) => e.stopPropagation()}
          >
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                style={{ color: "var(--accent-color)" }}
              >
                {raw}
              </a>
            ) : (
              "—"
            )}
          </td>
        );
      }
      */
      case "companySize": {
        if (isGeneric) {
          // No Of Employee — free text (counts like "50" and ranges like
          // "11-50" both occur), same data as the web-form field.
          return renderBuiltInLeadCell({
            lead,
            field: "companySize",
            label: "No Of Employee",
            value: lead.companySize,
            extraStyle: { color: "var(--text-secondary)" },
            renderValue: formatGenericEmployeeCount,
          });
        }
        const value =
          column.key === "lastUpdated"
            ? lead.updatedAt || lead.createdAt
            : lead.updatedAt;
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: value ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
          >
            {value ? formatDate(value) : "—"}
          </td>
        );
      }
      case "industry":
      case "note":
      case "stateCode":
      case "billingStateCode":
      case "firstTouchSource":
      case "lastTouchSource":
      case "treatmentOfInterest":
      case "gst": {
        // Inline-editable scalars — same Contact data as the web-form
        // Add-field list. Blank when empty (no dash placeholder).
        const scalarLabels = {
          industry: "Service Type",
          note: "Note",
          stateCode: "State",
          billingStateCode: "Billing State Code",
          firstTouchSource: "First Touch Source",
          lastTouchSource: "Last Touch Source",
          treatmentOfInterest: "Treatment Of Interest",
          gst: "GSTIN",
        };
        const noteActivity =
          column.key === "note"
            ? (lead.activities || [])
                .filter(
                  (activity) =>
                    activity.type === "Note" && activity.description,
                )
                .reduce(
                  (latest, activity) =>
                    !latest ||
                    new Date(activity.createdAt) > new Date(latest.createdAt)
                      ? activity
                      : latest,
                  null,
                )
            : null;
        const displayValue =
          column.key === "note"
            ? noteActivity?.description || lead.note || lead.description
            : lead[column.key];
        const plainDisplayValue =
          column.key === "note"
            ? plainTextLeadNote(displayValue)
            : displayValue;
        return renderBuiltInLeadCell({
          lead,
          field: column.key,
          label: scalarLabels[column.key] || column.label,
          value: plainDisplayValue,
          extraStyle: { color: "var(--text-secondary)" },
          renderValue: (displayValue) => {
            if (column.key === "note") {
              const noteText = plainTextLeadNote(displayValue);
              return isGeneric && noteText ? (
                <span className="lead-note-cell-preview">
                  <span className="lead-note-cell-text">{noteText}</span>
                  <button
                    type="button"
                    className="lead-note-more"
                    onClick={(event) => {
                      event.stopPropagation();
                      openGenericLeadNotesDetail(lead, noteActivity?.id);
                    }}
                    aria-label={`View all notes for ${lead.name || "lead"}`}
                  >
                    More
                  </button>
                </span>
              ) : noteText;
            }
            return displayValue ? String(displayValue) : "";
          },
          onEdit:
            isGeneric && column.key === "note"
              ? (row) => openGenericLeadNoteComposer(row)
              : undefined,
        });
      }
      case "birthDate":
      case "anniversary": {
        const dateValue = lead[column.key];
        return renderBuiltInLeadCell({
          lead,
          field: column.key,
          label: column.key === "birthDate" ? "Birth Date" : "Anniversary",
          value: toDateInputValue(dateValue),
          type: "date",
          extraStyle: { color: "var(--text-secondary)" },
          renderValue: () => (dateValue ? formatDate(toDateInputValue(dateValue)) : ""),
          // Clearing a date must write null — "" would 500 on the DateTime column.
          onSave: (row, _field, nextValue) =>
            updateLeadInlineValue(row, column.key, nextValue || null),
        });
      }
      case "lastUpdated": {
        const value = lead.updatedAt;
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: value ? "var(--text-primary)" : "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={value ? String(value) : undefined}
            onClick={(e) => e.stopPropagation()}
          >
            {value
              ? (isGeneric
                ? formatGenericCrmDateTime(value, retryTimezone)
                : formatDateTime(value))
              : "—"}
          </td>
        );
      }
      default:
        if (!isGeneric) return null;
        return (
          <td
            style={getBodyCellStyle(column.key, {
              color: "var(--text-secondary)",
              fontSize: "0.875rem",
            })}
            title={lead[column.key] == null ? undefined : String(lead[column.key])}
            onClick={(event) => event.stopPropagation()}
          >
            {lead[column.key] == null || lead[column.key] === ""
              ? "—"
              : String(lead[column.key])}
          </td>
        );
    }
  };
  const renderLeadNameBodyCell = (lead) => (
    <td
      style={getBodyCellStyle("name", { fontWeight: "500" })}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.5rem",
          minWidth: 0,
        }}
      >
        {canLeadBulkActions && (
          <input
            type="checkbox"
            {...(isGeneric && dragCheckboxProps(lead.id))}
            checked={selectedLeadIds.has(lead.id)}
            onChange={() => toggleSelect(lead.id)}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Select ${lead.name || "lead"}`}
            className="leads-selection-checkbox"
          />
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <BuiltInInlineCellEditor
            lead={lead}
            field="name"
            label="Name"
            value={lead.name}
            onSave={updateLeadInlineValue}
            required
            editOnDisplayClick={false}
            showEditButton={canLeadUpdate}
            disableTruncation
            renderValue={(name) => (
              <Link
                to={leadDetailPathWithListState(lead)}
                state={isGeneric
                  ? leadListNavigationState
                  : leadFullDetailNavigationState}
                onClick={(e) => {
                  e.stopPropagation();
                  rememberLeadListState();
                }}
                title={`${isGeneric ? "Open profile" : "Open full detail"} for ${name || "lead"}`}
                style={{
                  minWidth: 0,
                  overflow: "visible",
                  textOverflow: "clip",
                  whiteSpace: "nowrap",
                  color: "var(--accent-color)",
                  fontWeight: 700,
                  textDecoration: "none",
                }}
              >
                {name || "Unnamed lead"}
              </Link>
            )}
          />
        </div>
      </div>
    </td>
  );
  const renderLeadWorkflowBodyCell = (lead, key) => {
    if (!isGeneric) return null;
    const pickupStatus = pickupPlotStatusByContact.get(Number(lead.id));
    const overallStatus = pickupStatus
      ? `${PICKUP_STAGE_LABELS[pickupStatus.currentStage] || "Transport"}: ${formatPickupStatus(pickupStatus.currentStatus || pickupStatus.status)}`
      : "Not started";
    const pickupAddress = pickupStatus?.pickupAddress?.trim();
    const selectedPickupLocation = pickupLocationOptions.find(
      (location) => String(location.address || "").trim() === pickupAddress,
    );
    const currentPickupOption =
      pickupAddress && !selectedPickupLocation
        ? { id: `current-${lead.id}`, name: "Current pickup", address: pickupAddress }
        : null;
    const plotAssignmentCustomer = getPlotAssignmentCustomer(lead.id);
    const assignedPlots = getAssignedPlotsForLead(lead, pickupStatus);
    const transportWorkflowLocked = isTransportWorkflowLocked(pickupStatus);
    if (key === "interestedPlotArea") {
      return (
        <td
          className="generic-interested-plot-cell"
          style={getBodyCellStyle(key, { whiteSpace: "normal", overflowWrap: "anywhere" })}
          title={lead.interestedPlotArea || pickupStatus?.contact?.interestedPlotArea || undefined}
        >
          {lead.interestedPlotArea || pickupStatus?.contact?.interestedPlotArea || "Not captured"}
        </td>
      );
    }
    if (key === "pickupLocation") {
      return (
        <td
          className="generic-pickup-location-cell"
          style={getBodyCellStyle(key, { whiteSpace: "normal", overflowWrap: "anywhere", paddingRight: "1.5rem" })}
          onClick={(event) => event.stopPropagation()}
        >
          <div
            data-testid="generic-lead-pickup-location-content"
            style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, margin: ".25rem .5rem .25rem 0", padding: ".35rem .5rem", boxSizing: "border-box" }}
          >
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <PickupLocationSelect
                compact
                ariaLabel={`Pickup location for ${lead.name || "lead"}`}
                value={selectedPickupLocation?.id || currentPickupOption?.id || ""}
                disabled={pickupLocationOptions.length === 0 || savingPickupLocationId === Number(lead.id) || transportWorkflowLocked}
                onChange={(locationId) => saveLeadPickupLocation(lead, pickupStatus, locationId)}
                options={currentPickupOption ? [currentPickupOption, ...pickupLocationOptions] : pickupLocationOptions}
              />
            </div>
            {pickupAddress && (
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(pickupAddress)}`}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open pickup location for ${lead.name || "lead"} in Google Maps`}
                title="Open pickup location in Google Maps"
                style={{ ...actionIconBtn, display: "grid", placeItems: "center", flex: "0 0 auto", color: "var(--primary-color, var(--accent-color))" }}
              >
                <MapPin size={15} aria-hidden="true" style={{ flex: "0 0 auto" }} />
              </a>
            )}
          </div>
        </td>
      );
    }
    if (key === "plotAssign") {
      return (
        <td className="generic-plot-assign-cell" style={getBodyCellStyle(key, { whiteSpace: "normal", overflow: "visible" })} onClick={(event) => event.stopPropagation()}>
          <div>
            {isAdmin && assignedPlots.length > 0 && (
              <button type="button" className="btn-secondary" aria-label={`View plots for ${lead.name || "lead"}`} onClick={() => setViewingLeadPlots({ lead, plots: assignedPlots, customer: plotAssignmentCustomer, pickupStatus, selectedPlot: null })} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, width: "fit-content", padding: ".35rem .55rem", fontSize: ".72rem" }}>
                <Eye size={13} /> View plot
              </button>
            )}
            {isAdmin && assignedPlots.length === 0 && (
              <button type="button" className="btn-secondary" aria-label={`Assign plot to ${lead.name || "lead"}`} title={transportWorkflowLocked ? "Plot assignments are locked because transport has started" : "Assign plots"} onClick={() => openLeadPlotAssignment(lead)} disabled={transportWorkflowLocked} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 5, width: "fit-content", padding: ".35rem .55rem", fontSize: ".72rem" }}>
                <Plus size={13} /> Assign plot
              </button>
            )}
          </div>
        </td>
      );
    }
    if (key === "overallPickupStatus") {
      return (
        <td className="generic-overall-status-cell" style={getBodyCellStyle(key, { whiteSpace: "normal", overflow: "visible", paddingLeft: "1.5rem" })} onClick={(event) => event.stopPropagation()}>
          <div className="generic-overall-status-content">
            <strong>{overallStatus}</strong>
            {pickupStatus && (
              <button type="button" className="btn-secondary generic-overall-status-action" aria-label={`View all status for ${lead.name || "lead"}`} onClick={() => setViewingPickupStatus(pickupStatus)} style={{ display: "inline-flex", alignItems: "center", gap: 5, marginTop: 7, padding: ".32rem .5rem", fontSize: ".7rem" }}>
                <Eye size={13} /> View status
              </button>
            )}
          </div>
        </td>
      );
    }
    return null;
  };
  const renderLeadCallifiedBodyCell = (lead, key) => {
    if (key === "campaign") {
      return (
        <td className="leads-call-status-cell" style={getBodyCellStyle(key)} onClick={(e) => e.stopPropagation()}>
          <ScrollableSelect
            value={lead.callifiedCampaignId ? String(lead.callifiedCampaignId) : ""}
            onChange={(campaignId) => handleCampaignChange(lead, campaignId)}
            disabled={!callifiedConfigured || !canLeadUpdate}
            width={160}
            maxVisibleRows={5}
            ariaLabel={`Assign Callified campaign for ${lead.name || "lead"}`}
            placeholder="—"
            options={[{ value: "", label: "—" }, ...callifiedCampaigns.map((c) => ({ value: String(c.id), label: `${c.name || `Campaign ${c.id}`}${c.product_name ? ` — ${c.product_name}` : ""}` }))]}
          />
        </td>
      );
    }
    if (key === "callStatus") {
      const queueItem = callQueue.find((q) => q.lead.id === lead.id);
      const isConnected = queueItem && (queueItem.status === "calling" || queueItem.status === "waiting_for_completion");
      return (
        <td style={getBodyCellStyle(key)} onClick={(e) => e.stopPropagation()}>
          {isConnected ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", padding: ".25rem .75rem", borderRadius: "999px", fontSize: ".75rem", fontWeight: 600, background: "var(--status-warning-bg)", color: "var(--status-warning-text)" }}><RefreshCw size={12} style={{ animation: "spin 1s linear infinite" }} /> Connecting</span>
          ) : classifyingLeads.has(lead.id) ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: ".35rem", padding: ".25rem .75rem", borderRadius: "999px", fontSize: ".75rem", fontWeight: 600, background: "var(--surface-hover)", color: "var(--text-secondary)" }}><RefreshCw size={12} style={{ animation: "spin 1s linear infinite" }} /> Classifying…</span>
          ) : (
            <span style={{ display: "inline-flex", alignItems: "center", gap: ".35rem" }}>
              <ScrollableSelect
                className={`leads-status-select leads-status-select--${normalizeCallStatus(lead.callifiedLeadStatus)}`}
                value={normalizeCallStatus(lead.callifiedLeadStatus)}
                onChange={(value) => handleLeadStatusChange(lead, value)}
                options={CALL_STATUS_OPTIONS}
                disabled={!callifiedConfigured || !canLeadUpdate}
                ariaLabel={`Callified status for ${lead.name || "lead"}`}
                width="100%"
              />
              {lead.callifiedLeadStatus && normalizeCallStatus(lead.callifiedLeadStatus) !== CALL_STATUS.YET_TO_CALL && <LeadCallStatusHelp
                lead={lead}
                maxRetries={normalizeCallStatus(lead.callifiedLeadStatus) === CALL_STATUS.PENDING ? pendingMaxRetries : dnpMaxRetries}
                retryEnabled={normalizeCallStatus(lead.callifiedLeadStatus) === CALL_STATUS.PENDING ? pendingRetryEnabled : dnpRetryEnabled}
              />}
            </span>
          )}
        </td>
      );
    }
    if (key === "callifiedAi") {
      const count = callifiedSummaries[lead.id]?.callCount || 0;
      return (
        <td data-callified-ai-lead-id={String(lead.id)} data-callified-ai-highlighted={Number(lead.id) === focusedCallifiedLeadId ? "true" : undefined} aria-label={`Callified AI call for ${lead.name || "lead"}`} style={getBodyCellStyle(key, Number(lead.id) === focusedCallifiedLeadId ? { background: "color-mix(in srgb, var(--primary-color, var(--accent-color)) 18%, transparent)", boxShadow: "inset 0 0 0 2px var(--primary-color, var(--accent-color))" } : {})} onClick={(e) => e.stopPropagation()}>
          <button onClick={() => { if (!lead.phone) { notify.error("Phone number is required to make a call."); return; } if (!callifiedConfigured) { notify.info("Configure Callified in Settings → Integrations to make AI calls"); return; } setCallifiedCallLead(lead); }} title={callifiedConfigured ? `Call ${lead.name || "lead"} via AI` : "Configure Callified settings"} style={{ ...actionIconBtn, color: callifiedConfigured ? "var(--success-color)" : "var(--text-secondary)", opacity: callifiedConfigured ? 1 : 0.6, position: "relative" }}><Phone size={15} />{count > 0 && <span style={{ position: "absolute", top: -6, right: -6, minWidth: "18px", height: "18px", padding: "0 4px", borderRadius: "999px", background: "var(--accent-color)", color: "#fff", fontSize: ".65rem", fontWeight: 700, display: "inline-flex", alignItems: "center", justifyContent: "center", border: "2px solid var(--bg-color)" }}>{count > 99 ? "99+" : count}</span>}</button>
          <button onClick={() => { if (!callifiedConfigured) { notify.info("Configure Callified settings in Integrations to view call details"); return; } setCallifiedDetailsLead(lead); }} title={callifiedConfigured ? `View Callified call details for ${lead.name || "lead"}` : "Configure Callified settings"} style={{ ...actionIconBtn, marginLeft: 6, color: callifiedConfigured ? "var(--accent-color)" : "var(--text-secondary)", opacity: callifiedConfigured ? 1 : 0.6 }}><FileText size={15} /></button>
        </td>
      );
    }
    if (key === "callifiedScore") {
      const score = callifiedSummaries[lead.id]?.lastScore;
      if (score == null) return <td style={getBodyCellStyle(key)} onClick={(e) => e.stopPropagation()}><span style={{ color: "var(--text-secondary)", fontSize: ".875rem" }}>—</span></td>;
      const color = score >= 4 ? "var(--success-color)" : score >= 3 ? "var(--warning-color)" : "#ef4444";
      const bg = score >= 4 ? "rgba(16, 185, 129, 0.1)" : score >= 3 ? "rgba(245, 158, 11, 0.1)" : "rgba(239, 68, 68, 0.1)";
      return <td style={getBodyCellStyle(key)} onClick={(e) => e.stopPropagation()}><span style={{ padding: ".25rem .75rem", borderRadius: "999px", fontSize: ".75rem", fontWeight: "bold", background: bg, color, display: "inline-flex", alignItems: "center", gap: ".15rem" }}>{Array.from({ length: 5 }).map((_, index) => <span key={index} style={{ opacity: index < score ? 1 : 0.3 }}>★</span>)}<span style={{ marginLeft: 4 }}>{score}/5</span></span></td>;
    }
    return null;
  };
  const renderLeadTravelBodyCell = (lead, key) => {
    if (key === "subBrand") {
      return <td style={getBodyCellStyle(key, { color: "var(--text-secondary)", fontSize: ".875rem" })}>{lead.subBrand ? subBrandShortLabel(lead.subBrand) : <span style={{ color: "var(--border-color)" }}>-</span>}</td>;
    }
    if (key !== "amount") return null;
    const bv = bookingValueByContact[lead.id];
    const tmcEntry = tmcPaidByEmail[lead.email];
    const deals = dealsByContact[lead.id] || [];
    const total = bv?.value > 0 ? Number(bv.value) : tmcEntry?.paidTotal > 0 ? Number(tmcEntry.paidTotal) : deals.reduce((sum, deal) => sum + (Number(deal.amount) || 0), 0);
    const currency = bv?.currency || tmcEntry?.currency || deals[0]?.currency || "INR";
    return <td style={getBodyCellStyle(key, { fontWeight: 500, fontSize: ".875rem" })} title="Amount paid">{total > 0 ? `${currency} ${total.toLocaleString()}` : <span style={{ color: "var(--text-secondary)" }}>-</span>}</td>;
  };
  const renderLeadActionsBodyCell = (lead) => (
    <td style={getBodyCellStyle("actions", { padding: ".75rem .5rem", minWidth: `${getColumnWidth("actions")}px`, overflow: "visible", textOverflow: "clip" })} onClick={(e) => e.stopPropagation()}>
      {wellnessCall.enabled && <WellnessLeadCallButton lead={lead} onCall={() => wellnessCall.open(lead)} />}
      <button onClick={() => handleLeadViewAction(lead)} title="View lead" aria-label={`View ${lead.name || "lead"}`} style={actionIconBtn}><Eye size={15} /></button>
      {canLeadUpdate && <>
        <button onClick={() => openEdit(lead)} title="Edit lead" style={{ ...actionIconBtn, marginLeft: 6 }}><Pencil size={15} /></button>
        {isTravel && <button onClick={() => handleConvert(lead.id)} title="Convert to Prospect" aria-label={`Convert ${lead.name || "lead"} to Prospect`} style={{ ...actionIconBtn, color: "var(--success-color)", marginLeft: 6 }}><ArrowRightCircle size={15} /></button>}
      </>}
      {canLeadDelete && <button onClick={() => handleDelete(lead)} title="Delete lead" style={{ ...actionIconBtn, color: "var(--danger-color, #f43f5e)", marginLeft: 6 }}><Trash2 size={15} /></button>}
    </td>
  );
  const renderLeadColumnBodyCell = (lead, column) => {
    if (column.key === "name") return renderLeadNameBodyCell(lead);
    if (column.key === "actions") return renderLeadActionsBodyCell(lead);
    if (CALLIFIED_LEAD_COLUMN_KEYS.has(column.key)) return renderLeadCallifiedBodyCell(lead, column.key);
    if (["interestedPlotArea", "pickupLocation", "plotAssign", "overallPickupStatus"].includes(column.key)) return renderLeadWorkflowBodyCell(lead, column.key);
    if (["subBrand", "amount"].includes(column.key)) return renderLeadTravelBodyCell(lead, column.key);
    return renderLeadUserBodyCell(lead, column);
  };
  const previewLeadCurrent = previewLead
    ? leads.find((lead) => lead.id === previewLead.id) || previewLead
    : null;
  const previewCampaign =
    previewLeadCurrent &&
    callifiedCampaigns.find(
      (c) => String(c.id) === String(previewLeadCurrent.callifiedCampaignId),
    );
  const previewStatus = previewLeadCurrent
    ? getCallStatusMeta(previewLeadCurrent.callifiedLeadStatus)
    : null;
  const headerMenuRect = headerMenuState?.rect || null;
  const headerMenuWidth = Math.min(
    LEADS_HEADER_MENU_WIDTH,
    Math.max(0, window.innerWidth - 24),
  );
  const headerSubmenuWidth = Math.min(
    LEADS_HEADER_MENU_SUBMENU_WIDTH,
    Math.max(0, window.innerWidth - 24),
  );
  const headerMenuOpenUp = Boolean(
    headerMenuRect &&
    window.innerHeight - headerMenuRect.bottom - 12 < 260 &&
    headerMenuRect.top > 260,
  );
  const headerMenuTop = headerMenuRect
    ? Math.max(12, headerMenuRect.bottom + LEADS_HEADER_MENU_GAP)
    : 0;
  const headerMenuBottom = headerMenuRect
    ? Math.max(
        12,
        window.innerHeight - headerMenuRect.top + LEADS_HEADER_MENU_GAP,
      )
    : 0;
  const headerMenuLeft = headerMenuRect
    ? Math.max(
        12,
        Math.min(
          window.innerWidth - headerMenuWidth - 12,
          headerMenuRect.left,
        ),
      )
    : 0;
  const headerMenuMaxHeight = headerMenuRect
    ? Math.max(
        220,
        Math.min(
          headerMenuOpenUp
            ? headerMenuRect.top - 12
            : window.innerHeight - headerMenuRect.bottom - 12,
          420,
        ),
      )
    : 0;
  const headerSubmenuLeft = headerMenuRect
    ? Math.max(
        12,
        Math.min(
          window.innerWidth - headerSubmenuWidth - 12,
          headerMenuLeft + headerMenuWidth + LEADS_HEADER_MENU_GAP,
        ),
      )
    : 0;
  const headerSubmenuOpenLeft =
    headerMenuRect &&
    headerMenuLeft +
      headerMenuWidth +
      headerSubmenuWidth +
      LEADS_HEADER_MENU_GAP * 2 >
      window.innerWidth;
  const headerSubmenuFallbackLeft = headerMenuRect
    ? Math.max(
        12,
        headerMenuLeft -
          headerSubmenuWidth -
          LEADS_HEADER_MENU_GAP,
      )
    : 0;
  const headerSubmenuActualLeft = headerSubmenuOpenLeft
    ? headerSubmenuFallbackLeft
    : headerSubmenuLeft;
  const headerSubmenuMaxHeight = headerMenuRect ? headerMenuMaxHeight : 0;

  const handleLeadFieldCreated = (createdField) => {
    const fieldKey = createdField?.fieldKey;
    if (fieldKey) {
      const columnKey = `cf_${fieldKey}`;
      setCustomFieldDefs((current) => {
        const withoutDuplicate = current.filter(
          (field) => field.id !== createdField.id,
        );
        return [...withoutDuplicate, createdField].sort(
          (a, b) =>
            (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || a.id - b.id,
        );
      });
      setLeadColumnCatalog((current) =>
        current.some((column) => column.key === columnKey)
          ? current
          : [
              ...current,
              {
                key: columnKey,
                label: createdField.label,
                filterField: `custom_${createdField.id}`,
                filterKind:
                  createdField.fieldType === "date"
                    ? "date"
                    : createdField.fieldType === "number"
                      ? "number"
                      : createdField.fieldType === "checkbox"
                        ? "boolean"
                        : "text",
              },
            ],
      );
      setVisibleColumns((current) =>
        Array.isArray(current) && !current.includes(columnKey)
          ? [...current, columnKey]
          : current,
      );
    }
    setLeadFieldModalOpen(false);
  };

  return (
    <div
      className={`leads-page-root${isGeneric ? " leads-page-root--generic" : ""}${isTravel ? " leads-page-root--travel" : ""}${isWellness ? " leads-page-root--wellness" : ""}`}
      style={{
        padding: "2rem",
        animation: "fadeIn 0.3s ease",
        ...(isGeneric || isTravel
          ? {
              width: "100%",
              maxWidth: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              overflowX: "hidden",
            }
          : {}),
      }}
    >
      {/* Renders only when this page was opened as a drill-down from a report. */}
      <ReturnToBanner />
      <header
        className="leads-page-header"
        style={{
          marginBottom: "1rem",
          display: "flex",
          alignItems: isGeneric ? "flex-start" : "center",
          justifyContent: "space-between",
          gap: "0.75rem",
          flexWrap: "wrap",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: isGeneric ? "flex-start" : "center",
            flexDirection: isGeneric ? "column" : "row",
            gap: "0.75rem",
            minWidth: 0,
            flex: "1 1 240px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.75rem",
              minWidth: 0,
            }}
          >
            <UserPlus size={24} color="var(--text-primary)" />
            <div style={{ minWidth: 0 }}>
              <h1
                style={{
                  margin: 0,
                  fontSize: "1.5rem",
                  color: "var(--text-primary)",
                }}
              >
                Leads
              </h1>
              <p
                style={{
                  margin: "0.2rem 0 0",
                  color: "var(--text-secondary)",
                  fontSize: "0.875rem",
                }}
              >
                {leadsSummary}
              </p>
            </div>
          </div>
        </div>
        {/* Travel uses the full tenant-scoped custom-field manager. Generic
            keeps its existing quick-add modal on the Leads page. */}
        {supportsLeadCustomFields && (
          <div
            className="leads-page-header__actions"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
              flexWrap: "wrap",
            }}
          >
            {isGeneric && <span ref={setGenericTransferHost} className="leads-transfer-host" />}
            {isGeneric && duplicateOnly && (canLeadUpdate || canLeadDelete) && (
              <button type="button" className="btn-secondary" onClick={openDuplicateManagement} disabled={duplicateActionBusy}>
                {duplicateActionBusy ? "Loading duplicates…" : "Manage duplicates"}
              </button>
            )}
            {!isGeneric && (<button
              type="button"
              className="btn-secondary"
              onClick={() => {
                if (!isAdmin) {
                  notify.error("Lead field management requires admin access.");
                  return;
                }
                if (isTravel) {
                  navigate("/settings/lead-fields");
                } else {
                  setLeadFieldModalOpen(true);
                }
              }}
              title="Manage lead custom fields"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.45rem",
              }}
            >
              <SlidersHorizontal size={16} /> Lead Fields
            </button>)}
            {canLeadWrite && (
              <button
                type="button"
                data-tour="leads-create"
                className="btn-primary"
                aria-label="Create a new lead"
                onClick={openCreate}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.45rem",
                }}
              >
                <Plus size={16} /> Create Lead
              </button>
            )}
          </div>
        )}
      </header>
      <PortalWhenReady
        enabled={isGeneric || isTravel}
        target={isGeneric ? genericActionsToolbarHost : travelActionsToolbarHost}
      >
        <div
          id={isGeneric ? "leads-secondary-actions" : undefined}
          className={
            isGeneric
              ? `leads-actions-toolbar${mobileLeadActionsOpen ? " is-open" : ""}`
              : isTravel
                ? "travel-leads-actions-toolbar"
                : undefined
          }
          style={isGeneric ? undefined : {
            ...compactToolbarSurfaceStyle,
            marginBottom: isTravel && travelActionsToolbarHost ? 0 : "1rem",
            justifyContent: "flex-start",
            ...(isTravel && travelActionsToolbarHost
                ? {
                    flex: "0 1 auto",
                    width: "auto",
                    padding: 0,
                    border: 0,
                    borderRadius: 0,
                    background: "transparent",
                    boxShadow: "none",
                  }
                : {}),
          }}
        >
          <button
            type="button"
            className="btn-secondary leads-refresh-trigger"
            aria-label="Refresh"
            onClick={refreshAll}
            style={{
              ...compactToolbarButtonStyle,
            }}
          >
            <RefreshCw size={14} /> <span className="leads-refresh-label">Refresh</span>
          </button>
          {(isGeneric || isWellness) && (
            <PortalWhenReady enabled={isGeneric} target={genericTransferHost}>
            <CsvImportExportToolbar
              combinedMenu={isGeneric}
              entity="contacts"
              label="Leads"
              downloadBaseName={isGeneric ? "leads" : undefined}
              formats={["csv", "xlsx"]}
              genericLeadWizard={isGeneric && canLeadRead}
              genericCrm={isGeneric}
              genericLeadTimeZone={retryTimezone}
              showExport={!isGeneric || canLeadExport}
              allowImport={!isGeneric || canLeadWrite}
              onImported={isGeneric ? refreshAll : undefined}
              mappingFields={
                isGeneric ? genericLeadImportFields : []
              }
              compact
              getExportBody={getLeadExportBody}
              exportColumnOptions={leadExportColumnOptions}
              leadCountForMenu={selectedLeads.length > 0
                ? selectedLeads.length
                : leadPagination.filtersQuery === leadFiltersQuery
                  ? leadPagination.leadTotal
                  : null}
              endpoints={{
                export: "/api/csv/contacts/export.csv",
                template: "/api/csv/contacts/template.csv",
                meta: "/api/csv/contacts",
                import: "/api/csv/contacts/import.csv",
              }}
            />
            </PortalWhenReady>
          )}

          <span aria-hidden="true" style={compactToolbarDividerStyle} />

          {isGeneric && callifiedConfigured && canLeadWrite && (
            <>
              <LeadDemoCall campaigns={callifiedCampaigns} notify={notify} />
              <LeadCampaignDial campaigns={callifiedCampaigns} selectedIds={selectedCampaignIds} onSelection={setSelectedCampaignIds} onDial={handleDialSelectedCampaigns} disabled={callQueueActive} />
              <DialToolbar refreshKey={dialRunsVersion} canManage={['ADMIN','MANAGER'].includes(auth?.user?.role)} onChanged={() => setDialRunsVersion(version => version + 1)} onOpen={() => setCallStatusDrawerOpen(true)} onRequestStop={() => { setConfirmDrawerStop(true); setCallStatusDrawerOpen(true); }}>
              {upcomingBadge => <button
                type="button"
                className="btn-secondary leads-call-status-trigger"
                onClick={() => setCallStatusDrawerOpen(true)}
                style={{
                  ...compactToolbarButtonStyle,
                  padding: "0.42rem 0.7rem",
                }}
              >
                <CallStatusIcon size={15} /> Call Status {upcomingBadge}
              </button>}
              </DialToolbar>
            </>
          )}

          {!isGeneric && (
            <span aria-hidden="true" style={compactToolbarDividerStyle} />
          )}

          {!isGeneric && canLeadBulkActions && (
            <div
              className="lead-bulk-actions-control"
              style={{ position: "relative" }}
            >
              <button
                type="button"
                className="btn-secondary"
                onClick={handleLeadBulkActionsToggle}
                aria-haspopup="menu"
                aria-expanded={leadBulkActionsOpen}
                style={{
                  ...compactToolbarButtonStyle,
                  padding: "0.42rem 0.7rem",
                }}
              >
                <SlidersHorizontal size={14} />
                Bulk actions
                {leadBulkActionsOpen ? (
                  <ChevronUp size={14} />
                ) : (
                  <ChevronDown size={14} />
                )}
                {selectedLeads.length > 0 && (
                  <span
                    style={{
                      minWidth: 18,
                      height: 18,
                      padding: "0 5px",
                      borderRadius: 999,
                      background: "var(--accent-color)",
                      color: "#fff",
                      fontSize: "0.7rem",
                      fontWeight: 600,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {selectedLeads.length}
                  </span>
                )}
              </button>
              {leadBulkActionsOpen && (
                <PortalWhenReady
                  enabled={isTravel && isPhoneViewport}
                  target={typeof document !== "undefined" ? document.body : null}
                >
                  <>
                    {isTravel && isPhoneViewport && (
                      <div
                        className="lead-bulk-actions-backdrop"
                        aria-hidden="true"
                        onMouseDown={() => setLeadBulkActionsOpen(false)}
                      />
                    )}
                    <div
                    role="menu"
                    aria-label="Bulk actions"
                    className={`lead-bulk-actions-menu${isTravel && isPhoneViewport ? " lead-bulk-actions-menu--mobile-dialog" : ""}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    style={{
                      position: "absolute",
                      top: "calc(100% + 4px)",
                      // Travel places this trigger toward the right side of a
                      // clipped table card. Anchor that menu from the trigger's
                      // right edge so its 420px surface stays inside the card.
                      // Other verticals retain the left-edge alignment used by
                      // their standalone action rows.
                      left: isTravel ? "auto" : 0,
                      right: isTravel ? 0 : "auto",
                      zIndex: 1089,
                      width: "min(420px, 92vw)",
                      maxWidth: "calc(100vw - 1rem)",
                      boxSizing: "border-box",
                      padding: "0.85rem",
                      background: "var(--bg-color)",
                      border: "1px solid var(--border-color)",
                      borderRadius: 12,
                      boxShadow: "0 12px 32px rgba(0,0,0,0.2)",
                      display: "grid",
                      gap: "0.75rem",
                      ...(isTravel && isPhoneViewport
                        ? {
                            position: "fixed",
                            top: "50%",
                            right: "auto",
                            bottom: "auto",
                            left: "50%",
                            width: "min(28rem, calc(100vw - 1.5rem))",
                            maxWidth: "calc(100vw - 1.5rem)",
                            maxHeight: "calc(100dvh - 1.5rem)",
                            overflowY: "auto",
                            transform: "translate(-50%, -50%)",
                            zIndex: 1200,
                            ...(mobileBulkMenuRect
                              ? {
                                  left: mobileBulkMenuRect.left,
                                  top: mobileBulkMenuRect.top,
                                  width: mobileBulkMenuRect.width,
                                  maxWidth: mobileBulkMenuRect.width,
                                  maxHeight: mobileBulkMenuRect.maxHeight,
                                  transform: "none",
                                }
                              : {}),
                          }
                        : {}),
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.5rem",
                      }}
                    >
                      <strong
                        style={{
                          fontSize: "0.9rem",
                          color: "var(--text-primary)",
                        }}
                      >
                        Bulk actions
                      </strong>
                      <span
                        style={{
                          fontSize: "0.78rem",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {selectedLeads.length} selected
                      </span>
                    </div>
                    {selectedLeads.length === 0 && (
                      <div
                        style={{
                          fontSize: "0.85rem",
                          color: "var(--text-secondary)",
                          lineHeight: 1.5,
                        }}
                      >
                        Select one or more leads to use bulk actions.
                      </div>
                    )}
                    <div
                        style={{
                          display: "grid",
                          gap: "0.65rem",
                        }}
                      >
                        <div className="lead-bulk-selection-actions" style={{ display: "flex", gap: "0.5rem" }}>
                          <button type="button" className="btn-secondary" onClick={selectCurrentPageLeads} style={{ flex: 1, padding: "0.45rem 0.55rem", fontSize: "0.78rem" }}>Select current page</button>
                          <button type="button" className="btn-secondary" onClick={selectAllPresentLeads} style={{ flex: 1, padding: "0.45rem 0.55rem", fontSize: "0.78rem" }}>Select all present</button>
                        </div>
                        {isGeneric && canLeadUpdate && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => {
                              setLeadBulkActionsOpen(false);
                              handleDialSelectedLeads();
                            }}
                            disabled={callQueueActive || selectedLeads.length === 0}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: "0.35rem",
                              fontSize: "0.85rem",
                            }}
                          >
                            <Phone size={14} /> Dial selected
                          </button>
                        )}
                        {canLeadUpdate && (
                          <div
                            className="lead-bulk-assignment-actions"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.5rem",
                              flexWrap: "wrap",
                            }}
                          >
                            <select
                              className="input-field"
                              value={bulkAgent}
                              onChange={(e) => setBulkAgent(e.target.value)}
                              style={{
                                flex: 1,
                                minWidth: 180,
                                padding: "0.5rem",
                              }}
                              aria-label="Bulk assign staff"
                            >
                              <option value="">Unassign</option>
                              {staff.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name || s.email}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => {
                                setLeadBulkActionsOpen(false);
                                handleBulkAssign();
                              }}
                              disabled={selectedLeads.length === 0}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: "0.35rem",
                                fontSize: "0.85rem",
                              }}
                            >
                              Assign to staff
                            </button>
                          </div>
                        )}
                        {isGeneric && canLeadUpdate && callifiedConfigured && (
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.5rem",
                              flexWrap: "wrap",
                            }}
                          >
                            <select
                              className="input-field"
                              value={bulkCampaignId}
                              onChange={(e) =>
                                setBulkCampaignId(e.target.value)
                              }
                              disabled={bulkCampaignSaving || selectedLeads.length === 0}
                              style={{
                                flex: 1,
                                minWidth: 180,
                                padding: "0.5rem",
                              }}
                              aria-label="Bulk assign campaign"
                            >
                              <option value="">No campaign</option>
                              {callifiedCampaigns.map((campaign) => (
                                <option key={campaign.id} value={campaign.id}>
                                  {campaign.name || `Campaign ${campaign.id}`}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => {
                                setLeadBulkActionsOpen(false);
                                handleBulkAssignCampaign(
                                  bulkCampaignId || null,
                                );
                              }}
                              disabled={bulkCampaignSaving}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: "0.35rem",
                                fontSize: "0.85rem",
                              }}
                            >
                              <Filter size={14} /> Assign campaign
                            </button>
                          </div>
                        )}
                        {canLeadDelete && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => {
                              handleBulkDelete();
                            }}
                            disabled={selectedLeads.length === 0}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: "0.35rem",
                              fontSize: "0.85rem",
                            }}
                          >
                            <Trash2 size={14} /> Delete selected leads
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setSelectedLeads([]);
                            setBulkAgent("");
                            setBulkCampaignId("");
                            setLeadBulkActionsOpen(false);
                          }}
                          disabled={selectedLeads.length === 0}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: "0.35rem",
                            fontSize: "0.85rem",
                          }}
                        >
                          Clear selection
                        </button>
                      </div>
                    </div>
                  </>
                </PortalWhenReady>
              )}
            </div>
          )}

          {/* Lead Fields lives in the header for generic (see above); the
            lower-row Create Lead stays for non-generic tenants only. */}
          {!supportsLeadCustomFields && canLeadWrite && (
            <button
              type="button"
              className="btn-primary"
              aria-label="Create a new lead"
              onClick={openCreate}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.45rem",
                marginLeft: "auto",
              }}
            >
              <Plus size={16} /> Create Lead
            </button>
          )}

        </div>
      </PortalWhenReady>

      {scheduleSelection && <LeadScheduleDialog timezone={retryTimezone} contactIds={scheduleSelection} onClose={() => setScheduleSelection(null)} onScheduled={() => setDialRunsVersion(version => version + 1)} />}
      {callQueueActive && (
        <div
          className="card"
          style={{
            padding: "0.75rem 1rem",
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            marginBottom: "0.75rem",
            flexWrap: "wrap",
          }}
        >
          <RefreshCw
            size={16}
            style={{
              animation: "spin 1s linear infinite",
              color: "var(--accent-color)",
              flexShrink: 0,
            }}
          />
          <span style={{ fontWeight: 600, fontSize: "0.875rem" }}>
            Call queue
          </span>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.4rem",
              flexWrap: "wrap",
            }}
          >
            {callQueue.map((it, idx) => {
              const isActive =
                it.status === "calling" ||
                it.status === "waiting_for_completion";
              const label =
                it.status === "completed"
                  ? " — completed"
                  : it.status === "failed"
                    ? ` — ${it.error || "failed"}`
                    : it.status === "calling"
                      ? " — calling…"
                      : it.status === "waiting_for_completion"
                        ? " — on call / wrapping up…"
                        : " — pending";
              return (
                <span
                  key={idx}
                  style={{
                    padding: "0.2rem 0.5rem",
                    borderRadius: "999px",
                    fontSize: "0.75rem",
                    fontWeight: 600,
                    background:
                      it.status === "completed"
                        ? "rgba(16,185,129,0.12)"
                        : it.status === "failed"
                          ? "rgba(239,68,68,0.12)"
                          : isActive
                            ? "rgba(245,158,11,0.12)"
                            : "var(--surface-hover)",
                    color:
                      it.status === "completed"
                        ? "var(--success-color)"
                        : it.status === "failed"
                          ? "#ef4444"
                          : isActive
                            ? "var(--warning-color)"
                            : "var(--text-secondary)",
                  }}
                >
                  {it.lead.name || it.lead.phone || `Lead ${idx + 1}`}
                  {label}
                </span>
              );
            })}
          </div>
          <span
            style={{
              marginLeft: "auto",
              fontSize: "0.8125rem",
              color: "var(--text-secondary)",
              whiteSpace: "nowrap",
            }}
          >
            {
              callQueue.filter(
                (it) => it.status === "completed" || it.status === "failed",
              ).length
            }{" "}
            / {callQueue.length} done
          </span>
        </div>
      )}

      <div
        className={
          isGeneric
            ? "leads-content-shell"
            : isTravel
              ? "card travel-leads-table-card"
              : isWellness
                ? "card wellness-leads-table-card"
                : "card"
        }
        style={
          isGeneric
            ? { display: "flex", flexDirection: "column", gap: "1rem" }
            : { overflow: "hidden" }
        }
      >
        <div
          className={
            isGeneric
              ? "leads-toolbar-shell leads-controls-toolbar"
              : isTravel
                ? "travel-leads-search-toolbar"
                : isWellness
                  ? "wellness-leads-controls-toolbar"
                  : undefined
          }
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.75rem",
            flexWrap: "wrap",
            padding: "1rem",
            // Generic CRM only: detach the toolbar from the leads table into
            // its own card; the flex-column gap on the wrapper separates it
            // from the table card below. Other verticals keep the merged
            // toolbar + borderBottom exactly as before.
            ...(isGeneric
              ? {
                  border: "1px solid var(--border-color)",
                  borderRadius: "12px",
                  background: "var(--surface-color)",
                  order: 1,
                  minHeight: "70px",
                  flex: "0 0 auto",
                  boxSizing: "border-box",
                }
              : { borderBottom: "1px solid var(--border-color)" }),
          }}
        >
          <div
            className={isGeneric ? "leads-controls-search" : isTravel ? "travel-leads-search-controls" : undefined}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.65rem",
              flexWrap: "wrap",
              minWidth: 0,
              flex: showGenericSelectionActions ? "0 1 auto" : "1 1 520px",
            }}
          >
            <div
              className={isGeneric ? "generic-leads-search-field" : isWellness ? "wellness-leads-search-field" : undefined}
              style={{
                width: "min(100%, 300px)",
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 8px",
                height: 40,
                border: "1px solid var(--border-color)",
                borderRadius: 8,
                background: "var(--surface-hover)",
                boxSizing: "border-box",
              }}
            >
              <Search
                size={18}
                style={{
                  color: "var(--text-secondary)",
                  flex: "0 0 auto",
                }}
              />
              <input
                data-tour="leads-search"
                type="search"
                className={`input-field${isWellness ? " wellness-leads-search-input" : ""}`}
                placeholder="Search leads..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  if (isTravel) setLeadsPage(0);
                }}
                style={{
                  backgroundColor: "transparent",
                  border: 0,
                  outline: 0,
                  height: 38,
                  fontSize: "0.85rem",
                  flex: "1 1 auto",
                  minWidth: 0,
                  padding: "6px 0",
                  boxShadow: "none",
                }}
              />
            </div>

            <FilterPanel
              fieldsUrl={includesAllCrmStatuses ? "/api/contacts/filter-fields" : "/api/contacts/filter-fields?status=Lead"}
              valuesUrl={(field) =>
                includesAllCrmStatuses
                  ? `/api/contacts/filter-values/${field}?includeCrmStatuses=true`
                  : `/api/contacts/filter-values/${field}?status=Lead`
              }
              filters={filterPanelFilters}
              onReset={isGeneric ? () => {
                // Block the URL-hydration effect from restoring the old
                // dashboard drill-down during this same render cycle.
                resettingDrawerFiltersRef.current = true;
                applyingLeadsUrlStateRef.current = true;
                setAdvancedFilters([]);
                setLeadStatusFilter("");
                setDrillParams((previous) => {
                  const next = new URLSearchParams(previous);
                  ["medium", "filters", "callStatus", "leadStatus", "webForm"].forEach((key) => next.delete(key));
                  return next;
                }, { replace: true });
              } : undefined}
              onChange={(filters) => {
                setAdvancedFilters(filters);
                if (
                  isGeneric &&
                  assigneeFilter &&
                  !filters.some((filter) => filter.field === "assignedToId")
                ) {
                  setAssigneeFilter("");
                }
                const currentCallStatusFilter = advancedFilters.find(
                  (filter) => filter.field === "callifiedLeadStatus",
                );
                const nextCallStatusFilter = filters.find(
                  (filter) => filter.field === "callifiedLeadStatus",
                );
                const changedDashboardCallStatus =
                  isGeneric &&
                  drillParams.has("callStatus") &&
                  JSON.stringify(currentCallStatusFilter || null) !==
                    JSON.stringify(nextCallStatusFilter || null);
                if (changedDashboardCallStatus) {
                  setLeadStatusFilter("");
                  setDrillParams(
                    (previous) => {
                      const next = new URLSearchParams(previous);
                      next.delete("callStatus");
                      if (filters.length) {
                        next.set(
                          "filters",
                          JSON.stringify(
                            filters.map(({ field, operator, values }) => ({
                              field,
                              operator,
                              values,
                            })),
                          ),
                        );
                      } else {
                        next.delete("filters");
                      }
                      return next;
                    },
                    { replace: true },
                  );
                }
                if (isGeneric && filters.length === 0 && drillParams.has("medium")) {
                  setDrillParams(
                    (previous) => {
                      const next = new URLSearchParams(previous);
                      next.delete("medium");
                      next.delete("filters");
                      return next;
                    },
                    { replace: true },
                  );
                }
                if (isTravel) setLeadsPage(0);
              }}
              triggerLabel="Filter by"
              triggerIcon={
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.15rem",
                  }}
                >
                  <Filter size={14} />
                  <ChevronDown size={12} />
                </span>
              }
              showSelectedFilters={false}
              showCountBadge
              buttonTitle="Filter leads"
              buttonAriaLabel="Filter by"
              layoutVariant="freshsales"
              panelClassName={`filter-panel-leads-redesign${isGeneric ? " filter-panel-generic" : ""}`}
              clearSectionsOnReset={isGeneric}
              promoteAddedSections={isGeneric}
              pinSelectedValues={isGeneric}
              preserveDraftsOnClose={isGeneric}
              closeOnOutsideClick={!isGeneric}
              allowedFieldKeys={visibleLeadFilterFieldKeys}
              allowedFieldLabels={visibleLeadFilterFieldLabels}
              allowedFieldDefinitions={leadFilterFieldCatalog}
              allowedValueOptions={isGeneric ? { status: genericLeadStatuses.options } : undefined}
              savedTemplatesStorageKey={leadFilterTemplatesStorageKey}
              additionalDefaultFieldKeys={
                isTravel ? TRAVEL_ADDITIONAL_DEFAULT_FILTER_FIELDS : undefined
              }
              buttonStyle={{
                ...compactToolbarButtonStyle,
                height: 40,
                boxSizing: "border-box",
                padding: "0 0.85rem",
                fontSize: "0.85rem",
              }}
            />
            {isGeneric && (
              <button
                type="button"
                className="btn-secondary"
                aria-pressed={duplicateOnly}
                onClick={() => {
                  setLeads([]);
                  setDuplicateOnly((value) => !value);
                }}
                style={{ ...compactToolbarButtonStyle, height: 38, padding: "0 0.85rem", fontSize: "0.85rem", whiteSpace: "nowrap", ...(duplicateOnly ? { color: "var(--primary-color, var(--accent-color))", borderColor: "var(--primary-color, var(--accent-color))" } : {}) }}
              >
                {duplicateOnly ? "Duplicates only · Show all" : "Show duplicates"}
              </button>
            )}
            {isTravel && (
              <div
                ref={setTravelActionsToolbarHost}
                className="travel-leads-actions-host"
                style={{ display: "inline-flex", alignItems: "center", minWidth: 0 }}
              />
            )}
          </div>

          {showGenericSelectionActions && (
            <LeadSelectionBar
              inline
              progress={bulkProgress}
              count={selectedLeads.length}
              totalResults={leadPagination.filtersQuery === leadFiltersQuery ? leadPagination.total : 0}
              selectingAll={selectingAllResults}
              onSelectAll={selectAllLeadResults}
              canDial={canLeadWrite && callifiedConfigured}
              canUpdate={canLeadUpdate}
              canDelete={canLeadDelete}
              busy={Boolean(bulkProgress) || bulkCampaignSaving}
              staff={staff}
              campaigns={callifiedCampaigns}
              tags={leadTagCatalog}
              tagColors={leadTagColors}
              onClear={() => {
                allResultsRequest.current?.abort();
                allResultsRequest.current = null;
                setSelectingAllResults(false);
                setSelectedLeads([]);
                setBulkAgent('');
                setBulkCampaignId('');
              }}
              onDial={handleDialSelectedLeads}
              onSchedule={() => setScheduleSelection([...selectedLeads])}
              onAssignStaff={handleBulkAssign}
              onAssignCampaign={handleBulkAssignCampaign}
              onAddTags={handleBulkAddTags}
              onCreateTag={handleCreateLeadTag}
              onDeleteTag={(tag) => handleDeleteLeadTag(null, tag)}
              onDelete={handleBulkDelete}
            />
          )}

          <div
            className={isGeneric ? "leads-controls-actions" : isTravel ? "travel-leads-search-actions" : undefined}
            style={{
              display: showGenericSelectionActions ? "none" : "flex",
              alignItems: "center",
              gap: "0.5rem",
              flexWrap: "wrap",
            }}
          >
            {isGeneric && <>
              <button type="button" className="btn-secondary leads-mobile-actions-toggle" aria-expanded={mobileLeadActionsOpen} aria-controls="leads-secondary-actions" onClick={() => setMobileLeadActionsOpen(open => !open)}>More actions <ChevronDown size={14}/></button>
              <div ref={setGenericActionsToolbarHost} className="leads-generic-actions-host" />
            </>}
            {hasActiveLeadFilters && (
              <button
                type="button"
                className="btn-secondary leads-reset-filters-trigger"
                onClick={resetFilters}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "0.35rem",
                }}
              >
                <RefreshCw size={13} /> Reset filters
              </button>
            )}
            {isGeneric && canLeadRead && (
              <>
                <button
                  type="button"
                  className="btn-secondary leads-automation-trigger"
                  aria-label="Automation"
                  title="Automation"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (aiSettingsOpen) closeCallSettings();
                    else setAiSettingsOpen(true);
                  }}
                  disabled={callSettingsSaving}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "0.35rem",
                  }}
                >
                  <span className="leads-automation-symbol"><Zap size={15} />{(autoDialNewLeadsEnabled || autoCampaignRulesEnabled || dnpRetryEnabled || pendingRetryEnabled) && <span className="leads-automation-symbol-dot" aria-label="Automation enabled" />}</span>
                  Automation
                </button>
                {aiSettingsOpen &&
                  createPortal(
                    <>
                      <div
                        className="call-settings-backdrop lead-automation-backdrop"
                        style={{
                          position: "fixed",
                          inset: 0,
                          zIndex: 1100,
                          background: "rgba(0,0,0,0.45)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          padding: "1rem",
                        }}
                        onClick={closeCallSettings}
                        aria-hidden="true"
                      />
                      <div
                        className="call-settings-dialog lead-automation-dialog"
                        data-active-section={automationSection}
                        onClickCapture={(event) => { if (event.target.closest('[data-automation-setting], .call-settings-segmented button')) { automationDirtyRef.current = true; setAutomationDirty(true); setAutomationSaveStatus('Unsaved changes'); } }}
                        onChangeCapture={(event) => { if (event.target.closest('.call-settings-section')) { automationDirtyRef.current = true; setAutomationDirty(true); setAutomationSaveStatus('Unsaved changes…'); } }}
                        role="dialog"
                        aria-label="Automation"
                        aria-modal="true"
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          position: "fixed",
                          top: "50%",
                          left: "50%",
                          transform: "translate(-50%, -50%)",
                          zIndex: 1101,
                          width: "min(90vw, 420px)",
                          maxHeight: "85vh",
                          overflowY: "auto",
                          background: "var(--bg-color)",
                          border: "1px solid var(--border-color)",
                          borderRadius: "12px",
                          boxShadow: "0 20px 50px rgba(0,0,0,0.25)",
                          padding: "1.25rem",
                        }}
                      >
                        <div
                          className="call-settings-header"
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            marginBottom: "1rem",
                          }}
                        >
                          <div className="call-settings-heading">
                            <span className="call-settings-heading-icon">
                              <Settings size={18} />
                            </span>
                            <span>
                              <div className="lead-automation-title"><h3>Automation</h3><CallifiedConnection connected={callifiedConfigured} onConnect={() => navigate('/settings?section=integrations&integration=callified')} /></div>
                              <span>
                                Configure calling automation and lead outcomes
                              </span>
                            </span>
                          </div>
                          <div className="lead-automation-header-actions">
                          <CrmDialClock timezone={retryTimezone} sync />
                          <button
                            className="call-settings-close"
                            type="button"
                            onClick={closeCallSettings}
                            aria-label="Close call settings"
                            style={{
                              background: "none",
                              border: "none",
                              color: "var(--text-secondary)",
                              cursor: "pointer",
                              padding: "0.25rem",
                              display: "inline-flex",
                            }}
                          >
                            <X size={18} />
                          </button>
                          </div>
                        </div>

                        <div className="lead-automation-layout">
                          <nav className="lead-automation-nav" aria-label="Automation sections">
                            {[
                              { id: 'dialing', label: 'Dialing & refresh', hint: `Auto-dial ${autoDialNewLeadsEnabled ? 'on' : 'off'} · Refresh ${autoRefreshEnabled ? 'on' : 'off'}` },
                              { id: 'campaigns', label: 'Auto-assign campaigns', hint: autoCampaignRulesEnabled ? activeAutoCampaignRuleCount ? `${activeAutoCampaignRuleCount} active rules` : 'Needs a rule' : 'Off' },
                              { id: 'retries', label: 'Retries', hint: `Unanswered ${dnpRetryEnabled ? 'on' : 'off'} · Pending ${pendingRetryEnabled ? 'on' : 'off'}` },
                              { id: 'staff', label: 'Staff assignment', hint: assignStaffEnabled ? `On · ${assignStaffLogic === 'random' ? 'Random' : 'Round robin'}` : 'Off' },
                              { id: 'classification', label: 'Classification', hint: 'Transcript first, score as fallback' },
                              { id: 'runs', label: 'Dial runs', hint: 'Scheduled calls and queue controls' },
                            ].map((section) => <button type="button" key={section.id} aria-pressed={automationSection === section.id} onClick={() => setAutomationSection(section.id)}><strong>{section.label}</strong><small>{section.hint}</small><span className="lead-automation-nav-dot" data-status={section.id === 'campaigns' ? !autoCampaignRulesEnabled ? 'off' : !activeAutoCampaignRuleCount ? 'attention' : 'on' : section.id === 'dialing' ? autoDialNewLeadsEnabled || autoRefreshEnabled ? 'on' : 'off' : section.id === 'retries' ? dnpRetryEnabled || pendingRetryEnabled ? 'on' : 'off' : section.id === 'staff' ? assignStaffEnabled ? 'on' : 'off' : section.id === 'runs' ? callifiedConfigured ? 'on' : 'attention' : 'on'} aria-label={section.hint} /></button>)}
                          </nav>
                          <div className="lead-automation-content">

                        {/* 1. Auto Dial New Leads */}
                        <div
                          className="call-settings-section" data-automation-section="dialing" hidden={automationSection !== "dialing"}
                          style={{ marginBottom: "1rem" }}
                        >
                          <div
                            className="call-settings-section-title"
                          >
                            Auto Dial New Leads
                          </div>
                          <label
                          >
                            <input
                              type="checkbox"
                              checked={autoDialNewLeadsEnabled}
                              disabled={
                                callSettingsSaving || !canManageCallSettings
                              }
                              onChange={(e) => {
                                saveAutoDialNewLeadsEnabled(e.target.checked);
                              }}
                            />
                            Enable automatic dialing for new leads
                          </label>
                        </div>



                        {canLeadRead && <>              {/* Auto-assign campaign rules: dropdown shows a grid where each
                  rule maps a lead column + value to a Callified campaign. */}
              <div
                className="leads-auto-campaign-control" data-automation-section="campaigns" hidden={automationSection !== "campaigns"}
                style={{ position: "relative" }}
              >
                <button
                  type="button"
                  className="input-field"
                  onClick={() => setAutoCampaignRulesOpen((o) => !o)}
                  disabled={autoCampaignRulesLoading || autoCampaignRulesSaving}
                  aria-haspopup="menu"
                  aria-expanded={autoCampaignRulesOpen}
                  style={{
                    ...compactToolbarButtonStyle,
                    minWidth: "160px",
                    padding: "0.42rem 0.7rem",
                    cursor: "pointer",
                    position: "relative",
                  }}
                  aria-label="Auto-assign campaigns"
                  title="Configure rules to automatically assign Callified campaigns to new leads"
                >
                  <Settings size={14} />
                  <span
                    style={{
                      display: "inline-flex",
                      flexDirection: "column",
                      alignItems: "flex-start",
                      lineHeight: 1.05,
                    }}
                  >
                    <span>Auto-assign</span>
                    <span
                      style={{
                        fontSize: "0.7rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Callified Campaigns
                    </span>
                  </span>
                  {autoCampaignRulesEnabled && (
                    <span
                      aria-label={
                        autoCampaignAssignmentActive
                          ? `${activeAutoCampaignRuleCount} active auto-assign rule${activeAutoCampaignRuleCount === 1 ? "" : "s"}`
                          : "Auto-assign enabled with no active rules"
                      }
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        background: autoCampaignAssignmentActive
                          ? "var(--success-color, #22c55e)"
                          : "var(--warning-color, #f59e0b)",
                        marginLeft: "0.25rem",
                      }}
                    />
                  )}
                </button>

                {(autoCampaignRulesOpen || aiSettingsOpen) && (
                  <>

                    <div
                      className="card leads-auto-campaign-menu"
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: "absolute",
                        top: "calc(100% + 4px)",
                        // Anchor to the toolbar's right edge without allowing
                        // the popup to be pushed outside the viewport.
                        left: 0,
                        zIndex: 51,
                        width: "min(560px, calc(100vw - 24px))",
                        minWidth: 0,
                        maxWidth: "calc(100vw - 24px)",
                        boxSizing: "border-box",
                        padding: "1rem",
                        boxShadow: "0 10px 24px rgba(0,0,0,0.2)",
                        background: "var(--bg-color)",
                        border: "1px solid var(--border-color)",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          marginBottom: "0.75rem",
                        }}
                      >
                        <span
                          style={{
                            fontSize: "0.85rem",
                            fontWeight: 600,
                            color: "var(--text-primary)",
                          }}
                        >
                          Auto-assign campaigns
                        </span>
                        <label className="campaign-enable-switch">
                          <input
                            type="checkbox"
                            aria-label="Enable auto-assign campaigns"
                            checked={autoCampaignRulesEnabled}
                            disabled={autoCampaignRulesLoading || !canLeadWrite || savedCampaignPayload === null}
                            onChange={() => {
                              const next = !autoCampaignRulesEnabled;
                              markCampaignEdit();
                              setAutoCampaignRulesEnabled(next);
                            }}
                          />
                        </label>
                      </div>

                      <div
                        style={{
                          fontSize: "0.75rem",
                          color: "var(--text-secondary)",
                          marginBottom: "0.75rem",
                        }}
                      >
                        When a new lead arrives, the first matching rule assigns
                        the chosen campaign. Values match ignoring case, spaces,
                        and punctuation.
                      </div>

                      {autoCampaignRulesEnabled &&
                        activeAutoCampaignRuleCount === 0 && (
                          <div
                            role="status"
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--warning-color, #b45309)",
                              background: "rgba(245, 158, 11, 0.1)",
                              border: "1px solid rgba(245, 158, 11, 0.35)",
                              borderRadius: 6,
                              padding: "0.5rem 0.6rem",
                              marginBottom: "0.75rem",
                            }}
                          >
                            Auto-assign is on, but no rule is active. Complete a rule and turn it on.
                          </div>
                        )}

                      {autoCampaignRulesEnabled && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "0.5rem",
                          }}
                        >
                          {autoCampaignRules.map((rule) => {
                            // Reuse labels from the generic Leads catalog, but
                            // only for fields available before Contact creation.
                            // Custom fields are valid create-time inputs too.
                            const catalogOptions = leadColumnCatalog
                              .filter(
                                (col) =>
                                  AUTO_CAMPAIGN_RULE_COLUMN_KEYS.has(col.key) ||
                                  col.key.startsWith("cf_"),
                              )
                              .map((col) => ({
                                key: col.key,
                                label: col.label,
                              }));
                            const columnOptions = catalogOptions.length
                              ? catalogOptions
                              : [
                                  ...BUILTIN_RULE_COLUMNS,
                                  ...customFieldDefs.map((f) => ({
                                    key: `cf_${f.fieldKey}`,
                                    label: f.label,
                                  })),
                                ];
                            const disabled = autoCampaignRulesLoading || !canLeadWrite || savedCampaignPayload === null;
                            const editRule = (patch) => {
                              markCampaignEdit();
                              setAutoCampaignRules((rules) => rules.map((item) =>
                                item.id === rule.id ? { ...item, ...patch } : item,
                              ));
                            };
                            const removeRule = () => {
                              markCampaignEdit();
                              setAutoCampaignRules((rules) => rules.filter((item) => item.id !== rule.id));
                            };
                            return (
                              <div key={rule.id} className="campaign-rule-card">
                                <div className="campaign-rule-fields">
                                  <AutomationSelect
                                    value={rule.column || ""}
                                    disabled={disabled}
                                    onChange={(event) => editRule({ column: event.target.value })}
                                  >
                                    <option value="">Select column</option>
                                    {columnOptions.map((col) => (
                                      <option key={col.key} value={col.key}>{col.label}</option>
                                    ))}
                                  </AutomationSelect>
                                  <CampaignRuleValue key={rule.column} field={getHeaderFilterConfig(leadColumnCatalog.find(col => col.key === rule.column))?.fieldKey || rule.column}
                                    value={rule.value || ""} disabled={disabled} onChange={value => editRule({ value })} />
                                  <AutomationSelect
                                    value={rule.campaignId || ""}
                                    disabled={disabled}
                                    onChange={(event) => editRule({ campaignId: event.target.value })}
                                  >
                                    <option value="">Select campaign</option>
                                    {callifiedCampaigns.map((campaign) => (
                                      <option key={campaign.id} value={String(campaign.id)}>
                                        {campaign.name || `Campaign ${campaign.id}`}
                                      </option>
                                    ))}
                                  </AutomationSelect>
                                </div>
                                <div className="campaign-rule-actions">
                                  <label className="campaign-rule-active">
                                    <input
                                      className="auto-campaign-rule-checkbox"
                                      type="checkbox"
                                      checked={!!rule.enabled}
                                      disabled={disabled}
                                      onChange={(event) => editRule({ enabled: event.target.checked })}
                                    />
                                    Active
                                  </label>
                                  <button type="button" className="campaign-rule-remove" aria-label="Remove rule" title="Remove rule" disabled={disabled} onClick={removeRule}>
                                    <Trash2 size={14} />
                                  </button>

                                </div>
                              </div>
                            );
                          })}

                          <button
                            type="button"
                            disabled={autoCampaignRulesSaving || !canLeadWrite}
                            onClick={() => {
                              const next = [
                                ...autoCampaignRules,
                                {
                                  id: `rule-${Date.now()}`,
                                  enabled: true,
                                  column: "",
                                  value: "",
                                  campaignId: "",
                                },
                              ];
                              markCampaignEdit();
                              setAutoCampaignRules(next);
                            }}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              gap: "0.35rem",
                              marginTop: "0.5rem",
                              padding: "0.45rem 0.75rem",
                              borderRadius: 6,
                              border: "1px dashed var(--border-color)",
                              background: "transparent",
                              color: "var(--text-secondary)",
                              cursor: canLeadWrite ? "pointer" : "not-allowed",
                              fontSize: "0.8rem",
                              alignSelf: "stretch",
                            }}
                          >
                            <Plus size={14} /> Add rule
                          </button>

                          {!canLeadWrite && (
                            <div
                              className="call-settings-admin-note"
                              style={{
                                fontSize: "0.75rem",
                                color: "var(--text-secondary)",
                                marginTop: "0.5rem",
                              }}
                            >
                              A role with leads.write can change auto-assign
                              rules.
                            </div>
                          )}
                        </div>
                      )}

                      {autoCampaignRulesSaving && (
                        <div
                          style={{
                            fontSize: "0.75rem",
                            color: "var(--text-secondary)",
                            marginTop: "0.75rem",
                          }}
                        >
                          Saving…
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

</>}
                        {/* 2. DNP Settings */}
                        <div
                          className="call-settings-section call-settings-section-expandable" data-automation-section="retries" hidden={automationSection !== "retries"}
                          style={{ marginBottom: "1rem" }}
                        >
                          <div
                            className="call-settings-section-title"
                          >
                            Retry unanswered calls
                          </div>
                          <label
                          >
                            <input
                              type="checkbox"
                              checked={dnpRetryEnabled}
                              disabled={
                                dnpSettingsLoading ||
                                callSettingsSaving ||
                                !canManageCallSettings
                              }
                              onChange={(e) => {
                                saveDnpRetryEnabled(e.target.checked);
                              }}
                            />
                            Enable automatic DNP retries
                          </label>

                          {dnpRetryEnabled && (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "0.75rem",
                              }}
                            >
                              <div>
                                <label
                                  htmlFor="dnp-max-retries"
                                  style={{
                                    display: "block",
                                    fontSize: "0.8rem",
                                    color: "var(--text-secondary)",
                                    marginBottom: "0.35rem",
                                  }}
                                >
                                  Max retries
                                </label>
                                <AutomationStepper
                                  id="dnp-max-retries"
                                  type="number"
                                  min={1}
                                  max={10}
                                  value={dnpMaxRetries}
                                  disabled={
                                    dnpSettingsLoading ||
                                    callSettingsSaving ||
                                    !canManageCallSettings
                                  }
                                  onChange={(e) => {
                                    setDnpMaxRetries(Number(e.target.value));
                                  }}
                                  onBlur={(e) => {
                                    saveDnpMaxRetries(Number(e.target.value));
                                  }}
                                  style={{
                                    width: "70px",
                                    padding: "0.35rem 0.5rem",
                                    borderRadius: "6px",
                                    border: "1px solid var(--border-color)",
                                    background: "var(--surface)",
                                    color: "var(--text-primary)",
                                  }}
                                />
                              </div>

                              <RetryTimingControls
                                prefix="dnp"
                                mode={dnpRetryMode}
                                onModeChange={(value) =>
                                  saveDnpScheduleSetting(
                                    "mode",
                                    "feature.callified.dnp_retry.mode",
                                    value,
                                  )
                                }
                                intervalMinutes={dnpIntervalMinutes}
                                onIntervalChange={(value) => {
                                  setDnpIntervalMinutes(value);
                                  saveDnpIntervalMinutes(value);
                                }}
                                dayInterval={dnpDayInterval}
                                onDayIntervalChange={(value) =>
                                  saveDnpScheduleSetting(
                                    "dayInterval",
                                    "feature.callified.dnp_retry.day_interval",
                                    value,
                                  )
                                }
                                timeLocal={dnpTimeLocal}
                                onTimeLocalChange={(value) =>
                                  saveDnpScheduleSetting(
                                    "timeLocal",
                                    "feature.callified.dnp_retry.time_local",
                                    value,
                                  )
                                }
                                timezone={retryTimezone}
                                disabled={
                                  dnpSettingsLoading ||
                                  callSettingsSaving ||
                                  !canManageCallSettings
                                }
                              />
                            </div>
                          )}
                        </div>



                        {/* 3. Retry pending leads */}
                        <div
                          className="call-settings-section call-settings-section-expandable" data-automation-section="retries" hidden={automationSection !== "retries"}
                          style={{ marginBottom: "1rem" }}
                        >
                          <div
                            className="call-settings-section-title"
                          >
                            Retry pending leads
                          </div>
                          <label
                          >
                            <input
                              type="checkbox"
                              checked={pendingRetryEnabled}
                              disabled={
                                pendingSettingsLoading ||
                                callSettingsSaving ||
                                !canManageCallSettings
                              }
                              onChange={(e) =>
                                savePendingSetting(
                                  "enabled",
                                  "feature.callified.pending_retry.enabled",
                                  e.target.checked,
                                )
                              }
                            />
                            Enable automatic pending retries
                          </label>
                          {pendingRetryEnabled && (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "0.75rem",
                              }}
                            >
                              <div>
                                <label
                                  htmlFor="pending-max-retries"
                                  style={{
                                    display: "block",
                                    fontSize: "0.8rem",
                                    color: "var(--text-secondary)",
                                    marginBottom: "0.35rem",
                                  }}
                                >
                                  Max retries
                                </label>
                                <AutomationStepper
                                  id="pending-max-retries"
                                  aria-label="Pending max retries"
                                  type="number"
                                  min={1}
                                  max={10}
                                  value={pendingMaxRetries}
                                  disabled={
                                    pendingSettingsLoading ||
                                    callSettingsSaving ||
                                    !canManageCallSettings
                                  }
                                  onChange={(e) =>
                                    setPendingMaxRetries(Number(e.target.value))
                                  }
                                  onBlur={(e) =>
                                    savePendingSetting(
                                      "maxRetries",
                                      "feature.callified.pending_retry.max_retries",
                                      e.target.value,
                                    )
                                  }
                                  style={{
                                    width: "70px",
                                    padding: "0.35rem 0.5rem",
                                    borderRadius: "6px",
                                    border: "1px solid var(--border-color)",
                                    background: "var(--surface)",
                                    color: "var(--text-primary)",
                                  }}
                                />
                              </div>

                              <RetryTimingControls
                                prefix="pending"
                                mode={pendingRetryMode}
                                onModeChange={(value) =>
                                  savePendingSetting(
                                    "mode",
                                    "feature.callified.pending_retry.mode",
                                    value,
                                  )
                                }
                                intervalMinutes={pendingIntervalMinutes}
                                onIntervalChange={(value) => {
                                  setPendingIntervalMinutes(value);
                                  savePendingSetting(
                                    "interval",
                                    "feature.callified.pending_retry.interval_minutes",
                                    value,
                                  );
                                }}
                                dayInterval={pendingDayInterval}
                                onDayIntervalChange={(value) =>
                                  savePendingSetting(
                                    "dayInterval",
                                    "feature.callified.pending_retry.day_interval",
                                    value,
                                  )
                                }
                                timeLocal={pendingTimeLocal}
                                onTimeLocalChange={(value) =>
                                  savePendingSetting(
                                    "timeLocal",
                                    "feature.callified.pending_retry.time_local",
                                    value,
                                  )
                                }
                                timezone={retryTimezone}
                                disabled={
                                  pendingSettingsLoading ||
                                  callSettingsSaving ||
                                  !canManageCallSettings
                                }
                              />
                            </div>
                          )}
                        </div>



                        {/* Automatic Refresh */}
                        <div
                          className="call-settings-section" data-automation-section="dialing" hidden={automationSection !== "dialing"}
                          style={{ marginBottom: "1rem" }}
                        >
                          <div
                            className="call-settings-section-title"
                          >
                            Automatic Refresh
                          </div>
                          <label
                          >
                            <input
                              type="checkbox"
                              checked={autoRefreshEnabled}
                              disabled={callSettingsSaving || !canManageCallSettings}
                              onChange={(e) =>
                                saveAutoRefreshEnabled(e.target.checked)
                              }
                              style={{ marginTop: "0.15rem" }}
                            />
                            <span>
                              Enable automatic Callified Status refresh
                              <span
                                style={{
                                  display: "block",
                                  marginTop: "0.2rem",
                                  color: "var(--text-secondary)",
                                  fontSize: "0.75rem",
                                  lineHeight: 1.4,
                                }}
                              >
                                Only the Callified Status column refreshes
                                automatically: every 5 seconds during calls
                                and every 20 seconds otherwise. Manual refresh
                                updates the full lead list.
                              </span>
                            </span>
                          </label>
                        </div>



                        {/* 4. Staff assignment */}
                        <div
                          className="call-settings-section call-settings-section-expandable" data-automation-section="staff" hidden={automationSection !== "staff"}
                          style={{ marginBottom: "1rem" }}
                        >
                          <div
                            className="call-settings-section-title"
                          >
                            Staff assignment
                          </div>
                          <label
                          >
                            <input
                              type="checkbox"
                              checked={assignStaffEnabled}
                              disabled={
                                assignSettingsLoading ||
                                callSettingsSaving ||
                                !canManageCallSettings
                              }
                              onChange={(e) => {
                                saveAssignStaffEnabled(e.target.checked);
                              }}
                            />
                            Auto-assign qualified leads to staff
                          </label>

                          {assignStaffEnabled && (
                            <div
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "0.75rem",
                              }}
                            >
                              <div>
                                <label
                                  htmlFor="assign-staff-logic"
                                  style={{
                                    display: "block",
                                    fontSize: "0.8rem",
                                    color: "var(--text-secondary)",
                                    marginBottom: "0.35rem",
                                  }}
                                >
                                  Assign logic
                                </label>
                                <div className="automation-choice-grid" role="group" aria-label="Assign logic">
                                  {[['round_robin', 'Round robin', 'Takes turns across your staff.'], ['random', 'Random', 'Randomly assigns staff.']].map(([value, title, description]) => <button key={value} type="button" data-automation-setting aria-pressed={assignStaffLogic === value} disabled={assignSettingsLoading || callSettingsSaving || !canManageCallSettings} onClick={() => saveAssignStaffLogic(value)}><strong>{title}</strong><small>{description}</small></button>)}
                                </div>
                              </div>

                              {assignStaffLogic === "round_robin" && (
                                <div>
                                  <label
                                    htmlFor="assign-staff-leads-per-user"
                                    style={{
                                      display: "block",
                                      fontSize: "0.8rem",
                                      color: "var(--text-secondary)",
                                      marginBottom: "0.35rem",
                                    }}
                                  >
                                    Leads per user before moving to next
                                  </label>
                                  <AutomationStepper
                                    id="assign-staff-leads-per-user"
                                    type="number"
                                    min={1}
                                    max={50}
                                    value={assignStaffLeadsPerUser}
                                    disabled={
                                      assignSettingsLoading ||
                                      callSettingsSaving ||
                                      !canManageCallSettings
                                    }
                                    onChange={(e) => {
                                      setAssignStaffLeadsPerUser(
                                        Number(e.target.value),
                                      );
                                    }}
                                    onBlur={(e) => {
                                      saveAssignStaffLeadsPerUser(
                                        Number(e.target.value),
                                      );
                                    }}
                                    style={{
                                      width: "70px",
                                      padding: "0.35rem 0.5rem",
                                      borderRadius: "6px",
                                      border: "1px solid var(--border-color)",
                                      background: "var(--surface)",
                                      color: "var(--text-primary)",
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>



                        {/* 5. Classification */}
                        <div className="call-settings-section" data-automation-section="classification" hidden={automationSection !== "classification"}>
                          <div
                            className="call-settings-section-title"
                          >
                            Classification
                          </div>
                          <div
                            style={{
                              fontSize: "0.8rem",
                              color: "var(--text-secondary)",
                              lineHeight: 1.5,
                            }}
                          >
                            Callified transcript outcomes are used first. When
                            no explicit outcome is available, the Callified
                            quality score is used automatically as the fallback.
                          </div>
                        </div>

                        <div data-automation-section="runs" hidden={automationSection !== "runs"}>
                          {automationSection === 'runs' && <LeadDialRuns campaigns={callifiedCampaigns} canWrite={canLeadWrite} canManage={canLeadWrite && ['ADMIN', 'MANAGER'].includes(auth?.user?.role)} refreshKey={dialRunsVersion} onChanged={() => fetchLeads({ background: true })} />}
                        </div>
                          </div>
                          <button type="button" className="lead-automation-scroll-control lead-automation-scroll-control--up" aria-label="Scroll automation settings up" onClick={(event) => event.currentTarget.parentElement.querySelector('.lead-automation-content')?.scrollBy({ top: -160, behavior: 'smooth' })}><ChevronUp size={12} aria-hidden="true" /></button>
                          <button type="button" className="lead-automation-scroll-control lead-automation-scroll-control--down" aria-label="Scroll automation settings down" onClick={(event) => event.currentTarget.parentElement.querySelector('.lead-automation-content')?.scrollBy({ top: 160, behavior: 'smooth' })}><ChevronDown size={12} aria-hidden="true" /></button>
                        </div>
                        {!canManageCallSettings && (
                          <div
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--text-secondary)",
                              marginTop: "0.75rem",
                            }}
                          >
                            An authorized administrator can change these
                            settings.
                          </div>
                        )}
                        <div
                          className="call-settings-save-note"
                          style={{
                            display: "flex",
                            justifyContent: "flex-end",
                            gap: "0.65rem",
                            position: "sticky",
                            bottom: 0,
                            background: "var(--bg-color)",
                            paddingTop: "0.9rem",
                          }}
                        >
                          <small role="status" style={{ marginRight: 'auto', color: 'var(--text-secondary)', alignSelf: 'center', fontSize: '.72rem' }}>{campaignSaveError ? `Campaign rules could not save: ${campaignSaveError.message}` : autoCampaignRulesSaving || (savedCampaignPayload !== null && campaignPayload !== savedCampaignPayload) ? 'Saving campaign rules?' : automationSaveStatus}</small>
                          <button
                            type="button"
                            className="btn-primary"
                            onClick={closeCallSettings}
                          >
                            Done
                          </button>
                        </div>
                      </div>
                    </>,
                    document.body,
                  )}
              </>
            )}
            {supportsColumnCustomization && (
              <ColumnPicker
                triggerLabel={isGeneric ? 'Customize table' : undefined}
                density={isGeneric ? leadTableDensity : undefined}
                onDensityChange={setLeadTableDensity}
                onManageFields={isGeneric && isAdmin ? () => setLeadFieldModalOpen(true) : undefined}
                tableKey="leads"
                hiddenColumnKeys={isGeneric ? GENERIC_HIDDEN_COLUMN_PICKER_KEYS : undefined}
                onColumnsChange={(columns) =>
                  setVisibleColumns(
                    isGeneric
                      ? columns
                          .map((column) =>
                            column === "description" ? "note" : column,
                          )
                          .filter(
                            (column) =>
                              !GENERIC_HIDDEN_LEAD_COLUMN_KEYS.has(column),
                          )
                      : columns,
                  )
                }
                onAvailableColumnsChange={(columns) =>
                  setLeadColumnCatalog(
                    isGeneric
                      ? ensureGenericOverallStatusCatalog(
                          ensureGenericStatusCatalog(
                            ensureGenericPlotAssignCatalog(columns),
                          ),
                        ).filter(
                          (column) =>
                            !GENERIC_HIDDEN_LEAD_COLUMN_KEYS.has(column.key),
                        ).map((column) =>
                          column.key === "lifecycleStage"
                            ? { ...column, label: "Status" }
                            : column,
                        ).map((column) =>
                          column.key === "status"
                            ? { ...column, label: "Status" }
                            : column,
                        )
                      : columns,
                  )
                }
                deletableColumns={
                  isGeneric && isAdmin
                    ? customFieldDefs.map((field) => ({
                        id: field.id,
                        key: `cf_${field.fieldKey}`,
                        fieldKey: field.fieldKey,
                      }))
                    : []
                }
                onFieldDeleted={(field) => {
                  setCustomFieldDefs((current) =>
                    current.filter((item) => item.id !== field.id),
                  );
                  setLeadColumnCatalog((current) =>
                    current.filter((column) => column.key !== field.key),
                  );
                }}
              />
            )}
            {!isGeneric && canLeadUpdate && selectedLeads.length > 0 && (
              <>
                <span
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.85rem",
                  }}
                >
                  {selectedLeads.length} lead
                  {selectedLeads.length === 1 ? "" : "s"} selected
                </span>
                <select
                  className="input-field"
                  value={bulkAgent}
                  onChange={(e) => setBulkAgent(e.target.value)}
                  style={{ width: "auto", minWidth: 150 }}
                >
                  <option value="">Unassign</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || s.email}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleBulkAssign}
                >
                  Assign
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedLeads([]);
                    setBulkAgent("");
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: "var(--accent-color)",
                    cursor: "pointer",
                    fontSize: "0.85rem",
                  }}
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </div>
        <div
          className={`leads-split-table${isGeneric ? ` leads-split-table--no-topbar leads-split-table--density-${leadTableDensity}${!loading && expandedEmailGroups.size === 0 && leadTableRows.length > 0 && leadTableRows.length <= 10 ? " leads-split-table--compact-count" : ""}${!loading && filteredLeads.length === 0 ? " leads-split-table--empty" : ""}` : isTravel ? " leads-split-table--no-topbar leads-split-table--density-compact leads-split-table--travel-generic" : isWellness ? `leads-split-table--wellness-sticky leads-split-table--density-compact${!loading && filteredLeads.length > 0 && paginatedLeads.length <= 10 ? " leads-split-table--compact-count" : ""}` : ""}`}
          onWheel={
            usesSplitLeadTableLayout
              ? (event) => {
                  const grid = event.currentTarget;
                  const scrollbar = grid.querySelector(
                    ".top-scroll-sync__sticky-bottom",
                  );
                  if (
                    !scrollbar ||
                    scrollbar.scrollWidth <= scrollbar.clientWidth
                  )
                    return;

                  // Keep vertical wheel/touchpad gestures vertical, including when
                  // the grid is already at its top or bottom. Only an intentional
                  // horizontal gesture (or Shift+wheel) should move across columns.
                  const horizontalDelta = event.shiftKey
                    ? event.deltaY
                    : Math.abs(event.deltaX) > Math.abs(event.deltaY)
                      ? event.deltaX
                      : 0;
                  if (!horizontalDelta) return;
                  const multiplier =
                    event.deltaMode === 1
                      ? 16
                      : event.deltaMode === 2
                        ? grid.clientWidth
                        : 1;
                  scrollbar.scrollLeft += horizontalDelta * multiplier;
                }
              : undefined
          }
          onTouchStart={
            usesSplitLeadTableLayout
              ? (event) => {
                  const touch = event.touches[0];
                  const scrollbar = event.currentTarget.querySelector(
                    ".top-scroll-sync__sticky-bottom",
                  );
                  if (!touch || !scrollbar) return;
                  leadsHorizontalTouchRef.current = {
                    x: touch.clientX,
                    y: touch.clientY,
                    scrollLeft: scrollbar.scrollLeft,
                    scrollbar,
                  };
                }
              : undefined
          }
          onTouchMove={
            usesSplitLeadTableLayout
              ? (event) => {
                  const gesture = leadsHorizontalTouchRef.current;
                  const touch = event.touches[0];
                  if (!gesture || !touch) return;
                  const deltaX = gesture.x - touch.clientX;
                  const deltaY = gesture.y - touch.clientY;
                  if (
                    Math.abs(deltaX) < 8 ||
                    Math.abs(deltaX) <= Math.abs(deltaY)
                  )
                    return;
                  gesture.scrollbar.scrollLeft = gesture.scrollLeft + deltaX;
                  if (event.cancelable) event.preventDefault();
                }
              : undefined
          }
          onTouchEnd={
            usesSplitLeadTableLayout
              ? () => {
                  leadsHorizontalTouchRef.current = null;
                }
              : undefined
          }
          style={
            isGeneric
              ? {
                  border: "1px solid var(--border-color)",
                  borderRadius: "16px",
                  background: "var(--surface-color)",
                  flex: "0 0 auto",
                  // CSS bounds this Generic CRM table viewport so only the
                  // records move beneath the sticky column headers.
                  // Generic order: toolbar (1) → table (2) → pagination (3).
                  order: 2,
                }
              : isWellness
                ? {
                    display: "flex",
                    flexDirection: "row",
                    flexWrap: "nowrap",
                    alignItems: "stretch",
                    flex: "0 0 auto",
                    width: "100%",
                    minWidth: 0,
                    maxWidth: "100%",
                    height:
                      !loading &&
                      filteredLeads.length > 0 &&
                      paginatedLeads.length <= 10
                        ? "auto"
                        : "clamp(300px, calc(100dvh - 24rem), 640px)",
                    minHeight:
                      !loading &&
                      filteredLeads.length > 0 &&
                      paginatedLeads.length <= 10
                        ? 0
                        : "300px",
                    maxHeight:
                      !loading &&
                      filteredLeads.length > 0 &&
                      paginatedLeads.length <= 10
                        ? "none"
                        : "640px",
                    overflowX: "clip",
                    overflowY:
                      !loading &&
                      filteredLeads.length > 0 &&
                      paginatedLeads.length <= 10
                        ? "visible"
                        : "auto",
                    boxSizing: "border-box",
                    overscrollBehavior: "contain",
                  }
                : undefined
          }
        >
          {leadsFrozenColumnDefs.length > 0 && (
            <div
              className="leads-table-frozen-pane"
              style={
                usesSplitLeadTableLayout
                  ? { "--leads-name-pane-width": leadsFrozenTableWidthCss }
                  : { width: leadsFrozenTableWidthCss }
              }
            >
              {/* Keep the frozen Name pane aligned with the top scrollbar. */}
              {showLeadsTopScrollbar && (
                <div className="leads-table-frozen-spacer" />
              )}
              <table
                ref={leadsFrozenTableRef}
                className={`${leadsTableClassName} leads-table--frozen`}
                style={{
                  width: "100%",
                  borderCollapse: "separate",
                  borderSpacing: 0,
                  textAlign: "left",
                  minWidth: "100%",
                  tableLayout: "fixed",
                }}
              >
                <colgroup>
                  {leadsFrozenColumnDefs.map((column) => (
                    <col
                      key={column.key}
                      style={{
                        width: usesSplitLeadTableLayout
                          ? "100%"
                          : `${getColumnWidth(column.key)}px`,
                      }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr
                    className="leads-table-header-row"
                    style={{
                      backgroundColor: "var(--table-header-bg)",
                    }}
                  >
                    {renderColumnHeaderCell(
                      "name",
                      "Name",
                      { paddingRight: "2rem" },
                      {},
                      renderHeaderMenuTrigger({ key: "name", label: "Name" }),
                      canLeadBulkActions ? (
                        <input
                          type="checkbox"
                          checked={allVisibleLeadsSelected}
                          ref={(input) => {
                            if (input)
                              input.indeterminate = someVisibleLeadsSelected;
                          }}
                          onChange={toggleSelectAll}
                          disabled={isGeneric && (selectingAllResults || leadPagination.filtersQuery !== leadFiltersQuery)}
                          onClick={(e) => e.stopPropagation()}
                          aria-label="Select all leads"
                          className="leads-selection-checkbox"
                        />
                      ) : null,
                    )}
                  </tr>
                </thead>
                <tbody>
                  {loading || filteredLeads.length === 0 ? (
                    <tr>
                      <td
                        style={getBodyCellStyle("name", { fontWeight: "500" })}
                      />
                    </tr>
                  ) : (
                    leadTableRows.map(({ lead, child }) => (
                      <tr
                        key={lead.id}
                        data-lead-row-id={String(lead.id)}
                        data-selected={isGeneric && selectedLeadIds.has(lead.id) ? "true" : undefined}
                        style={{
                          cursor: isGeneric || isTravel ? "default" : "pointer",
                        }}
                        className={child ? 'leads-email-group-child' : isGeneric || isTravel ? undefined : "table-row-hover"}
                        onClick={() => {
                          if (!isGeneric && !isTravel) openLeadDetail(lead);
                        }}
                        title={isGeneric || isTravel ? undefined : "Open lead detail"}
                      >
                        <td
                          style={getBodyCellStyle("name", {
                            fontWeight: "500",
                          })}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "0.5rem",
                              minWidth: 0,
                            }}
                          >
                            {child && <span className="leads-email-group-indent" aria-hidden="true" />}
                            {canLeadBulkActions && (
                              <input
                                type="checkbox"
                                {...(isGeneric && dragCheckboxProps(lead.id))}
                                checked={selectedLeadIds.has(lead.id)}
                                disabled={isGeneric && (selectingAllResults || leadPagination.filtersQuery !== leadFiltersQuery)}
                                onChange={() => {
                                  if (isGeneric && !child && lead.emailGroupChildren?.length > 0 && !selectedLeadIds.has(lead.id) && !manualSelectionGroups.has(lead.id)) {
                                    setGroupSelectionLead(lead);
                                  } else {
                                    toggleSelect(lead.id);
                                  }
                                }}
                                onClick={(e) => e.stopPropagation()}
                                aria-label={`Select ${lead.name || "lead"}`}
                                className="leads-selection-checkbox"
                              />
                            )}
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <BuiltInInlineCellEditor
                                lead={lead}
                                field="name"
                                label="Name"
                                value={lead.name}
                                onSave={updateLeadInlineValue}
                                validateName={isGeneric}
                                onValidationError={notify.error}
                                required
                                editOnDisplayClick={false}
                                showEditButton={canLeadUpdate}
                                afterEdit={isGeneric && !child && lead.emailGroupChildren?.length > 0 ? (
                                  <span className="leads-email-group-control">
                                  {Array.isArray(seenEmailGroups[emailGroupKey(lead)]) && emailGroupIds(lead).some((id) => !seenEmailGroups[emailGroupKey(lead)].includes(id)) && <span className="leads-email-group-new" aria-label="New submission">+</span>}
                                  <button type="button" className="leads-email-group-toggle"
                                    aria-label={`${expandedEmailGroups.has(lead.id) ? 'Collapse' : 'Expand'} leads for ${lead.email}`}
                                    title={`${lead.emailGroupChildren.length + 1} duplicate leads based on email`}
                                    aria-expanded={expandedEmailGroups.has(lead.id)}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setExpandedEmailGroups((current) => {
                                        const next = new Set(current);
                                        if (next.has(lead.id)) next.delete(lead.id); else next.add(lead.id);
                                        return next;
                                      });
                                      markEmailGroupSeen(lead);
                                    }}>
                                    {lead.emailGroupChildren.length + 1}
                                    <ChevronDown size={11} style={{ transform: expandedEmailGroups.has(lead.id) ? 'rotate(180deg)' : undefined }} />
                                  </button>
                                  </span>
                                ) : null}
                                disableTruncation
                                renderValue={(name) => (
                                  <Link
                                    to={leadDetailPathWithListState(lead)}
                                    state={isGeneric
                                      ? leadListNavigationState
                                      : leadFullDetailNavigationState}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      rememberLeadListState();
                                    }}
                                    title={`${isGeneric ? "Open profile" : "Open full detail"} for ${name || "lead"}`}
                                    style={{
                                      minWidth: 0,
                                      overflow: "visible",
                                      textOverflow: "clip",
                                      whiteSpace: "nowrap",
                                      color: "var(--accent-color)",
                                      fontWeight: 700,
                                      textDecoration: "none",
                                    }}
                                    onMouseEnter={(e) => {
                                      e.currentTarget.style.textDecoration =
                                        "underline";
                                    }}
                                    onMouseLeave={(e) => {
                                      e.currentTarget.style.textDecoration =
                                        "none";
                                    }}
                                  >
                                    {name || "Unnamed lead"}
                                  </Link>
                                )}
                              />
                            </div>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
          <div className="leads-table-scroll-pane">
            <TopScrollSync
              forceScrollbar={showLeadsTopScrollbar}
              scrollWidth={leadsScrollableTableMinWidth}
              topBarLeadingWidth={leadsFrozenTableWidth}
              stickyTop
              stickyTopOffset={0}
              hideTopBar={usesSplitLeadTableLayout}
              stickyBottom={usesSplitLeadTableLayout}
              // Keep the synchronized scrollbar at the bottom of the records
              // viewport while the frozen and scrollable panes share one row flow.
              hideBottomScrollbar={usesSplitLeadTableLayout}
              verticalOverflow="visible"
              contentRole={isTravel ? "region" : undefined}
              contentAriaLabel={isTravel ? "Scrollable lead columns" : undefined}
              contentTabIndex={isTravel ? 0 : undefined}
            >
              <table
                ref={leadsScrollableTableRef}
                className={`${leadsTableClassName} leads-table--scrollable`}
                style={{
                  width: "100%",
                  borderCollapse: "separate",
                  borderSpacing: 0,
                  textAlign: "left",
                  minWidth: leadsScrollableTableMinWidth,
                  tableLayout: "fixed",
                }}
              >
                <colgroup>
                  {leadsScrollableColumnDefs.map((column) => (
                    <col
                      key={column.key}
                      style={{ width: `${getColumnWidth(column.key)}px` }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr
                    className="leads-table-header-row"
                    style={{
                      backgroundColor: "var(--table-header-bg)",
                    }}
                  >
                    {leadsScrollableColumnDefs.map((column) => (
                      <Fragment key={column.key}>
                        {renderLeadColumnHeaderCell(column)}
                      </Fragment>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td
                        colSpan={leadsScrollableColumnDefs.length}
                        style={{
                          padding: "2rem",
                          textAlign: "center",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Loading leads...
                      </td>
                    </tr>
                  ) : filteredLeads.length === 0 ? (
                    <tr>
                      <td
                        colSpan={leadsScrollableColumnDefs.length}
                        style={{
                          padding: "2rem",
                          textAlign: "center",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {!isGeneric && "No leads found"}
                      </td>
                    </tr>
                  ) : (
                    leadTableRows.map(({ lead, child }) => (
                      <tr
                        key={lead.id}
                        data-lead-row-id={String(lead.id)}
                        data-selected={isGeneric && selectedLeadIds.has(lead.id) ? "true" : undefined}
                        style={{
                          cursor: isGeneric || isTravel ? "default" : "pointer",
                        }}
                        className={child ? 'leads-email-group-child' : isGeneric || isTravel ? undefined : "table-row-hover"}
                        onClick={() => {
                          if (!isGeneric && !isTravel) openLeadDetail(lead);
                        }}
                        title={isGeneric || isTravel ? undefined : "Open lead detail"}
                      >
                        {leadsScrollableColumnDefs.map((column) => (
                          <Fragment key={column.key}>
                            {renderLeadColumnBodyCell(lead, column)}
                          </Fragment>
                        ))}
                        {legacyLeadCellsEnabled && (
                          <>
                            {!isGeneric && (
                          <td
                            style={getBodyCellStyle("name", {
                              fontWeight: "500",
                            })}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: "0.5rem",
                                minWidth: 0,
                              }}
                            >
                              {canLeadBulkActions && (
                                <input
                                  type="checkbox"
                                  {...(isGeneric && dragCheckboxProps(lead.id))}
                                  checked={selectedLeadIds.has(lead.id)}
                                  onChange={() => toggleSelect(lead.id)}
                                  onClick={(e) => e.stopPropagation()}
                                  aria-label={`Select ${lead.name || "lead"}`}
                                  className="leads-selection-checkbox"
                                />
                              )}
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <BuiltInInlineCellEditor
                                  lead={lead}
                                  field="name"
                                  label="Name"
                                  value={lead.name}
                                  onSave={updateLeadInlineValue}
                                  validateName={isGeneric}
                                  onValidationError={notify.error}
                                  required
                                  editOnDisplayClick={false}
                                  showEditButton={canLeadUpdate}
                                  disableTruncation
                                  renderValue={(name) => (
                                    <Link
                                      to={leadDetailPathWithListState(lead)}
                                      state={leadListNavigationState}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        rememberLeadListState();
                                      }}
                                      title={`Open profile for ${name || "lead"}`}
                                      style={{
                                        minWidth: 0,
                                        overflow: "visible",
                                        textOverflow: "clip",
                                        whiteSpace: "nowrap",
                                        color: "var(--accent-color)",
                                        fontWeight: 700,
                                        textDecoration: "none",
                                      }}
                                    >
                                      {name || "Unnamed lead"}
                                    </Link>
                                  )}
                                />
                              </div>
                            </div>
                          </td>
                        )}
                        {leadUserColumnsBeforeCallified.map((column) => (
                          <Fragment key={column.key}>
                            {renderLeadUserBodyCell(lead, column)}
                          </Fragment>
                        ))}
                        {isGeneric &&
                          (() => {
                            const pickupStatus = pickupPlotStatusByContact.get(
                              Number(lead.id),
                            );
                            const overallStatus = pickupStatus
                              ? `${PICKUP_STAGE_LABELS[pickupStatus.currentStage] || "Transport"}: ${formatPickupStatus(pickupStatus.currentStatus || pickupStatus.status)}`
                              : "Not started";
                            const pickupAddress =
                              pickupStatus?.pickupAddress?.trim();
                            const selectedPickupLocation =
                              pickupLocationOptions.find(
                                (location) =>
                                  String(location.address || "").trim() ===
                                  pickupAddress,
                              );
                            const currentPickupOption =
                              pickupAddress && !selectedPickupLocation
                                ? {
                                    id: `current-${lead.id}`,
                                    name: "Current pickup",
                                    address: pickupAddress,
                                  }
                                : null;
                            const plotAssignmentCustomer =
                              getPlotAssignmentCustomer(lead.id);
                            const assignedPlots = getAssignedPlotsForLead(
                              lead,
                              pickupStatus,
                            );
                            const transportWorkflowLocked =
                              isTransportWorkflowLocked(pickupStatus);
                            return (
                              <>
                                {isLeadFixedColumnVisible(
                                  "interestedPlotArea",
                                ) && (
                                  <td
                                    className="generic-interested-plot-cell"
                                    style={getBodyCellStyle(
                                      "interestedPlotArea",
                                      {
                                        whiteSpace: "normal",
                                        overflowWrap: "anywhere",
                                      },
                                    )}
                                    title={
                                      lead.interestedPlotArea ||
                                      pickupStatus?.contact
                                        ?.interestedPlotArea ||
                                      undefined
                                    }
                                  >
                                    {lead.interestedPlotArea ||
                                      pickupStatus?.contact
                                        ?.interestedPlotArea ||
                                      "Not captured"}
                                  </td>
                                )}
                                {isLeadFixedColumnVisible("pickupLocation") && (
                                  <td
                                    className="generic-pickup-location-cell"
                                    style={getBodyCellStyle("pickupLocation", {
                                      whiteSpace: "normal",
                                      overflowWrap: "anywhere",
                                      paddingRight: "1.5rem",
                                    })}
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <div
                                      data-testid="generic-lead-pickup-location-content"
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 7,
                                        minWidth: 0,
                                        margin: ".25rem .5rem .25rem 0",
                                        padding: ".35rem .5rem",
                                        boxSizing: "border-box",
                                      }}
                                    >
                                      <div
                                        style={{
                                          flex: "1 1 auto",
                                          minWidth: 0,
                                        }}
                                      >
                                        <PickupLocationSelect
                                          compact
                                          ariaLabel={`Pickup location for ${lead.name || "lead"}`}
                                          value={
                                            selectedPickupLocation?.id ||
                                            currentPickupOption?.id ||
                                            ""
                                          }
                                          disabled={
                                            pickupLocationOptions.length ===
                                              0 ||
                                            savingPickupLocationId ===
                                              Number(lead.id) ||
                                            transportWorkflowLocked
                                          }
                                          onChange={(locationId) =>
                                            saveLeadPickupLocation(
                                              lead,
                                              pickupStatus,
                                              locationId,
                                            )
                                          }
                                          options={
                                            currentPickupOption
                                              ? [
                                                  currentPickupOption,
                                                  ...pickupLocationOptions,
                                                ]
                                              : pickupLocationOptions
                                          }
                                        />
                                      </div>
                                      {pickupAddress && (
                                        <a
                                          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(pickupAddress)}`}
                                          target="_blank"
                                          rel="noreferrer"
                                          aria-label={`Open pickup location for ${lead.name || "lead"} in Google Maps`}
                                          title="Open pickup location in Google Maps"
                                          style={{
                                            ...actionIconBtn,
                                            display: "grid",
                                            placeItems: "center",
                                            flex: "0 0 auto",
                                            color:
                                              "var(--primary-color, var(--accent-color))",
                                          }}
                                        >
                                          <MapPin
                                            size={15}
                                            aria-hidden="true"
                                            style={{ flex: "0 0 auto" }}
                                          />
                                        </a>
                                      )}
                                    </div>
                                  </td>
                                )}
                                {isLeadFixedColumnVisible("plotAssign") && (
                                  <td
                                    className="generic-plot-assign-cell"
                                    style={getBodyCellStyle("plotAssign", {
                                      whiteSpace: "normal",
                                      overflow: "visible",
                                    })}
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <div>
                                      {isAdmin && assignedPlots.length > 0 && (
                                        <button
                                          type="button"
                                          className="btn-secondary"
                                          aria-label={`View plots for ${lead.name || "lead"}`}
                                          onClick={() =>
                                            setViewingLeadPlots({
                                              lead,
                                              plots: assignedPlots,
                                              customer: plotAssignmentCustomer,
                                              pickupStatus,
                                              selectedPlot: null,
                                            })
                                          }
                                          style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            gap: 5,
                                            width: "fit-content",
                                            padding: ".35rem .55rem",
                                            fontSize: ".72rem",
                                          }}
                                        >
                                          <Eye size={13} /> View plot
                                        </button>
                                      )}
                                      {isAdmin &&
                                        assignedPlots.length === 0 && (
                                          <button
                                            type="button"
                                            className="btn-secondary"
                                            aria-label={`Assign plot to ${lead.name || "lead"}`}
                                            title={
                                              transportWorkflowLocked
                                                ? "Plot assignments are locked because transport has started"
                                                : "Assign plots"
                                            }
                                            onClick={() =>
                                              openLeadPlotAssignment(lead)
                                            }
                                            disabled={transportWorkflowLocked}
                                            style={{
                                              display: "inline-flex",
                                              alignItems: "center",
                                              justifyContent: "center",
                                              gap: 5,
                                              width: "fit-content",
                                              padding: ".35rem .55rem",
                                              fontSize: ".72rem",
                                            }}
                                          >
                                            <Plus size={13} /> Assign plot
                                          </button>
                                        )}
                                    </div>
                                  </td>
                                )}
                                {isLeadFixedColumnVisible(
                                  "overallPickupStatus",
                                ) && (
                                  <td
                                    className="generic-overall-status-cell"
                                    style={getBodyCellStyle(
                                      "overallPickupStatus",
                                      {
                                        whiteSpace: "normal",
                                        overflow: "visible",
                                        paddingLeft: "1.5rem",
                                      },
                                    )}
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <div className="generic-overall-status-content">
                                      <strong>{overallStatus}</strong>
                                      {pickupStatus && (
                                        <button
                                          type="button"
                                          className="btn-secondary generic-overall-status-action"
                                          aria-label={`View all status for ${lead.name || "lead"}`}
                                          onClick={() =>
                                            setViewingPickupStatus(pickupStatus)
                                          }
                                          style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 5,
                                            marginTop: 7,
                                            padding: ".32rem .5rem",
                                            fontSize: ".7rem",
                                          }}
                                        >
                                          <Eye size={13} /> View status
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                )}
                              </>
                            );
                          })()}
                        {isLeadFixedColumnVisible("campaign") && (
                          <td
                            style={getBodyCellStyle("campaign")}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ScrollableSelect
                              value={
                                lead.callifiedCampaignId
                                  ? String(lead.callifiedCampaignId)
                                  : ""
                              }
                              onChange={(campaignId) =>
                                handleCampaignChange(lead, campaignId)
                              }
                              disabled={!callifiedConfigured || !canLeadUpdate}
                              width={160}
                              maxVisibleRows={5}
                              ariaLabel={`Assign Callified campaign for ${lead.name || "lead"}`}
                              placeholder="—"
                              options={[
                                { value: "", label: "—" },
                                ...callifiedCampaigns.map((c) => ({
                                  value: String(c.id),
                                  label: `${c.name || `Campaign ${c.id}`}${c.product_name ? ` — ${c.product_name}` : ""}`,
                                })),
                              ]}
                            />
                          </td>
                        )}
                        {isLeadFixedColumnVisible("callStatus") && (
                          <td
                            className="leads-call-status-cell"
                            style={getBodyCellStyle("callStatus")}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(() => {
                              const queueItem = callQueue.find(
                                (q) => q.lead.id === lead.id,
                              );
                              const isConnected =
                                queueItem &&
                                (queueItem.status === "calling" ||
                                  queueItem.status ===
                                    "waiting_for_completion");
                              if (isConnected) {
                                return (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "0.35rem",
                                      padding: "0.25rem 0.75rem",
                                      borderRadius: "999px",
                                      fontSize: "0.75rem",
                                      fontWeight: 600,
                                      background: "rgba(16, 185, 129, 0.15)",
                                      color: "#10b981",
                                    }}
                                  >
                                    <RefreshCw
                                      size={12}
                                      style={{
                                        animation: "spin 1s linear infinite",
                                      }}
                                    />{" "}
                                    Connected
                                  </span>
                                );
                              }
                              if (classifyingLeads.has(lead.id)) {
                                return (
                                  <span
                                    style={{
                                      display: "inline-flex",
                                      alignItems: "center",
                                      gap: "0.35rem",
                                      padding: "0.25rem 0.75rem",
                                      borderRadius: "999px",
                                      fontSize: "0.75rem",
                                      fontWeight: 600,
                                      background: "var(--surface-hover)",
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    <RefreshCw
                                      size={12}
                                      style={{
                                        animation: "spin 1s linear infinite",
                                      }}
                                    />{" "}
                                    Classifying…
                                  </span>
                                );
                              }
                              const meta = getCallStatusMeta(
                                lead.callifiedLeadStatus,
                              );
                              return (
                                <span
                                  style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "0.35rem",
                                  }}
                                >
                                  <select
                                    className="input-field leads-call-status-select"
                                    value={normalizeCallStatus(
                                      lead.callifiedLeadStatus,
                                    )}
                                    onChange={(e) =>
                                      handleLeadStatusChange(
                                        lead,
                                        e.target.value,
                                      )
                                    }
                                    disabled={
                                      !callifiedConfigured || !canLeadUpdate
                                    }
                                    style={{
                                      padding: "0.25rem 0.6rem",
                                      borderRadius: "999px",
                                      fontSize: "0.75rem",
                                      fontWeight: 600,
                                      border: "none",
                                      cursor: "pointer",
                                      minWidth: "125px",
                                      color: meta.color,
                                      backgroundColor: meta.bg,
                                    }}
                                    aria-label={`Callified status for ${lead.name || "lead"}`}
                                  >
                                    {CALL_STATUS_OPTIONS.map((o) => (
                                      <option key={o.value} value={o.value}>
                                        {o.label}
                                      </option>
                                    ))}
                                  </select>
                                  {lead.callifiedLeadStatus &&
                                    normalizeCallStatus(
                                      lead.callifiedLeadStatus,
                                    ) !== CALL_STATUS.YET_TO_CALL && (
                                      <LeadCallStatusHelp lead={lead} maxRetries={dnpMaxRetries} />
                                    )}
                                </span>
                              );
                            })()}
                          </td>
                        )}
                        {isLeadFixedColumnVisible("callifiedAi") && (
                          <td
                            data-callified-ai-lead-id={String(lead.id)}
                            data-callified-ai-highlighted={
                              Number(lead.id) === focusedCallifiedLeadId
                                ? "true"
                                : undefined
                            }
                            aria-label={`Callified AI call for ${lead.name || "lead"}`}
                            style={getBodyCellStyle(
                              "callifiedAi",
                              Number(lead.id) === focusedCallifiedLeadId
                                ? {
                                    background:
                                      "color-mix(in srgb, var(--primary-color, var(--accent-color)) 18%, transparent)",
                                    boxShadow:
                                      "inset 0 0 0 2px var(--primary-color, var(--accent-color))",
                                  }
                                : {},
                            )}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              onClick={() => {
                                if (!lead.phone) {
                                  notify.error(
                                    "Phone number is required to make a call.",
                                  );
                                  return;
                                }
                                if (!callifiedConfigured) {
                                  notify.info(
                                    "Configure Callified in Settings → Integrations to make AI calls",
                                  );
                                  return;
                                }
                                setCallifiedCallLead(lead);
                              }}
                              title={
                                callifiedConfigured
                                  ? `Call ${lead.name || "lead"} via AI`
                                  : "Configure Callified settings"
                              }
                              style={{
                                ...actionIconBtn,
                                color: callifiedConfigured
                                  ? "var(--success-color)"
                                  : "var(--text-secondary)",
                                opacity: callifiedConfigured ? 1 : 0.6,
                                position: "relative",
                              }}
                            >
                              <Phone size={15} />
                              {(() => {
                                const count =
                                  callifiedSummaries[lead.id]?.callCount || 0;
                                if (count <= 0) return null;
                                return (
                                  <span
                                    style={{
                                      position: "absolute",
                                      top: -6,
                                      right: -6,
                                      minWidth: "18px",
                                      height: "18px",
                                      padding: "0 4px",
                                      borderRadius: "999px",
                                      background: "var(--accent-color)",
                                      color: "#fff",
                                      fontSize: "0.65rem",
                                      fontWeight: 700,
                                      display: "inline-flex",
                                      alignItems: "center",
                                      justifyContent: "center",
                                      border: "2px solid var(--bg-color)",
                                    }}
                                  >
                                    {count > 99 ? "99+" : count}
                                  </span>
                                );
                              })()}
                            </button>
                            <button
                              onClick={() => {
                                if (!callifiedConfigured) {
                                  notify.info(
                                    "Configure Callified in Settings → Integrations to view call details",
                                  );
                                  return;
                                }
                                setCallifiedDetailsLead(lead);
                              }}
                              title={
                                callifiedConfigured
                                  ? `View Callified call details for ${lead.name || "lead"}`
                                  : "Configure Callified settings"
                              }
                              style={{
                                ...actionIconBtn,
                                marginLeft: 6,
                                color: callifiedConfigured
                                  ? "var(--accent-color)"
                                  : "var(--text-secondary)",
                                opacity: callifiedConfigured ? 1 : 0.6,
                              }}
                            >
                              <FileText size={15} />
                            </button>
                          </td>
                        )}
                        {isLeadFixedColumnVisible("callifiedScore") && (
                          <td
                            style={getBodyCellStyle("callifiedScore")}
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(() => {
                              const score =
                                callifiedSummaries[lead.id]?.lastScore;
                              if (score == null) {
                                return (
                                  <span
                                    style={{
                                      color: "var(--text-secondary)",
                                      fontSize: "0.875rem",
                                    }}
                                  >
                                    —
                                  </span>
                                );
                              }
                              const color =
                                score >= 4
                                  ? "var(--success-color)"
                                  : score >= 3
                                    ? "var(--warning-color)"
                                    : "#ef4444";
                              const bg =
                                score >= 4
                                  ? "rgba(16, 185, 129, 0.1)"
                                  : score >= 3
                                    ? "rgba(245, 158, 11, 0.1)"
                                    : "rgba(239, 68, 68, 0.1)";
                              return (
                                <span
                                  style={{
                                    padding: "0.25rem 0.75rem",
                                    borderRadius: "999px",
                                    fontSize: "0.75rem",
                                    fontWeight: "bold",
                                    background: bg,
                                    color,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: "0.15rem",
                                  }}
                                >
                                  {Array.from({ length: 5 }).map((_, i) => (
                                    <span
                                      key={i}
                                      style={{ opacity: i < score ? 1 : 0.3 }}
                                    >
                                      ★
                                    </span>
                                  ))}
                                  <span style={{ marginLeft: 4 }}>
                                    {score}/5
                                  </span>
                                </span>
                              );
                            })()}
                          </td>
                        )}
                        {leadUserColumnsAfterCallified.map((column) => (
                          <Fragment key={column.key}>
                            {renderLeadUserBodyCell(lead, column)}
                          </Fragment>
                        ))}
                        {isTravel && (
                          <td
                            style={getBodyCellStyle("subBrand", {
                              color: "var(--text-secondary)",
                              fontSize: "0.875rem",
                            })}
                          >
                            {lead.subBrand ? (
                              subBrandShortLabel(lead.subBrand)
                            ) : (
                              <span style={{ color: "var(--border-color)" }}>
                                -
                              </span>
                            )}
                          </td>
                        )}
                        {isTravel &&
                          (() => {
                            // 1. Itinerary advancePaidAmount (highest fidelity  set by sync/webhook)
                            const bv = bookingValueByContact[lead.id];
                            if (bv && bv.value > 0) {
                              return (
                                <td
                                  style={getBodyCellStyle("amount", {
                                    fontWeight: 500,
                                    fontSize: "0.875rem",
                                  })}
                                  title="Amount paid"
                                >
                                  {bv.currency || "INR"}{" "}
                                  {Number(bv.value).toLocaleString()}
                                </td>
                              );
                            }
                            // 2. TMC instalment paid totals keyed by parent email  covers leads
                            // whose parent contact has no itinerary row (common for school trips).
                            const tmcEntry = tmcPaidByEmail[lead.email];
                            if (tmcEntry && tmcEntry.paidTotal > 0) {
                              return (
                                <td
                                  style={getBodyCellStyle("amount", {
                                    fontWeight: 500,
                                    fontSize: "0.875rem",
                                  })}
                                  title="Amount paid"
                                >
                                  {tmcEntry.currency || "INR"}{" "}
                                  {Number(tmcEntry.paidTotal).toLocaleString()}
                                </td>
                              );
                            }
                            const deals = dealsByContact[lead.id] || [];
                            const total = deals.reduce(
                              (s, d) => s + (Number(d.amount) || 0),
                              0,
                            );
                            const currency = deals[0]?.currency || "INR";
                            return (
                              <td
                                style={getBodyCellStyle("amount", {
                                  fontWeight: 500,
                                  fontSize: "0.875rem",
                                })}
                              >
                                {total > 0 ? (
                                  `${currency} ${total.toLocaleString()}`
                                ) : (
                                  <span
                                    style={{ color: "var(--text-secondary)" }}
                                  >
                                    -
                                  </span>
                                )}
                              </td>
                            );
                          })()}
                        <td
                          style={getBodyCellStyle("actions", {
                            padding: "0.75rem 0.5rem",
                            minWidth: `${getColumnWidth("actions")}px`,
                            overflow: "visible",
                            textOverflow: "clip",
                          })}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {wellnessCall.enabled && (
                            <WellnessLeadCallButton
                              lead={lead}
                              onCall={() => wellnessCall.open(lead)}
                            />
                          )}
                          <button
                            onClick={() => handleLeadViewAction(lead)}
                            title="View lead"
                            aria-label={`View ${lead.name || "lead"}`}
                            style={actionIconBtn}
                          >
                            <Eye size={15} />
                          </button>
                          {canLeadUpdate && (
                            <>
                              <button
                                onClick={() => openEdit(lead)}
                                title="Edit lead"
                                style={{ ...actionIconBtn, marginLeft: 6 }}
                              >
                                <Pencil size={15} />
                              </button>
                              {isTravel && <button
                                onClick={() => handleConvert(lead.id)}
                                title="Convert to Prospect"
                                aria-label={`Convert ${lead.name || "lead"} to Prospect`}
                                style={{
                                  ...actionIconBtn,
                                  color: "var(--success-color)",
                                  marginLeft: 6,
                                }}
                              >
                                <ArrowRightCircle size={15} />
                              </button>}
                            </>
                          )}
                          {canLeadDelete && (
                            <button
                              onClick={() => handleDelete(lead)}
                              title="Delete lead"
                              style={{
                                ...actionIconBtn,
                                color: "var(--danger-color, #f43f5e)",
                                marginLeft: 6,
                              }}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </td>
                          </>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </TopScrollSync>
          </div>
          {isGeneric && !loading && filteredLeads.length === 0 && (
            <div className="leads-generic-empty-state" role="status">
              No leads found
            </div>
          )}
        </div>
        {isGeneric && (
          <PickupCustomerStatusDialog
            customer={viewingPickupStatus}
            onClose={() => setViewingPickupStatus(null)}
          />
        )}
        {isGeneric && assigningPlotLead && (
          <div
            role="presentation"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1200,
              display: "grid",
              placeItems: "center",
              padding: 16,
              background: "rgba(15,23,42,.55)",
            }}
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-labelledby="lead-assign-plots-title"
              className="card"
              onSubmit={assignLeadPlots}
              style={{
                width: "min(620px, 100%)",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: "1.5rem",
                background: "var(--modal-bg, var(--surface-color))",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 12,
                  marginBottom: 14,
                }}
              >
                <div>
                  <h2 id="lead-assign-plots-title" style={{ margin: 0 }}>
                    Assign plots
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {assigningPlotLead.name || "Lead"}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  aria-label="Close assign plots"
                  onClick={closeLeadPlotAssignment}
                  disabled={assigningPlots}
                >
                  <X size={17} />
                </button>
              </div>
              <p style={{ color: "var(--text-secondary)", fontSize: ".84rem" }}>
                Choose one Plot / Site name, then select one or more available
                plot numbers. Reserved and sold plots are hidden.
              </p>
              <label
                style={{
                  display: "grid",
                  gap: 6,
                  fontWeight: 700,
                  fontSize: ".8rem",
                }}
              >
                Plot / Site
                <select
                  className="input-field"
                  aria-label="Plot or site name"
                  value={assigningPlotName}
                  disabled={assigningPlots}
                  onChange={(event) => {
                    setAssigningPlotName(event.target.value);
                    setAssigningPlotIds([]);
                  }}
                >
                  {availablePlotAssignmentNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <div
                role="group"
                aria-label="Plots to assign"
                style={{
                  display: "grid",
                  gap: 8,
                  maxHeight: 340,
                  overflowY: "auto",
                  marginTop: 14,
                }}
              >
                {assigningPlotOptions.map((plotOption) => {
                  const alreadyAssigned = alreadyAssignedPlotIds.has(
                    Number(plotOption.id),
                  );
                  const checked = assigningPlotIds.includes(
                    Number(plotOption.id),
                  );
                  return (
                    <label
                      key={plotOption.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 10,
                        padding: ".75rem",
                        border: "1px solid var(--border-color)",
                        borderRadius: 10,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={alreadyAssigned || checked}
                        disabled={alreadyAssigned || assigningPlots}
                        onChange={(event) =>
                          setAssigningPlotIds((current) =>
                            event.target.checked
                              ? [...current, Number(plotOption.id)]
                              : current.filter(
                                  (id) => id !== Number(plotOption.id),
                                ),
                          )
                        }
                      />
                      <span>
                        <strong>Plot {plotOption.plotNumber}</strong>
                        <small
                          style={{
                            display: "block",
                            marginTop: 2,
                            color: "var(--text-secondary)",
                          }}
                        >
                          {plotOption.name}
                          {plotOption.block
                            ? ` · Block ${plotOption.block}`
                            : ""}
                          {alreadyAssigned ? " · Already assigned" : ""}
                        </small>
                      </span>
                    </label>
                  );
                })}
                {!assigningPlotOptions.length && (
                  <div
                    style={{
                      display: "grid",
                      gap: 6,
                      padding: "1rem",
                      border: "1px dashed var(--border-color)",
                      borderRadius: 10,
                      color: "var(--text-secondary)",
                      fontSize: ".8rem",
                    }}
                  >
                    <strong style={{ color: "var(--text-primary)" }}>
                      No available plot numbers
                    </strong>
                    <span>
                      All plot numbers for this Plot / Site are reserved, sold,
                      inactive, or unavailable.
                    </span>
                  </div>
                )}
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 10,
                  marginTop: 18,
                }}
              >
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={closeLeadPlotAssignment}
                  disabled={assigningPlots}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!assigningPlotIds.length || assigningPlots}
                >
                  {assigningPlots
                    ? "Assigning…"
                    : assigningPlotIds.length
                      ? `Assign ${assigningPlotIds.length} plot${assigningPlotIds.length === 1 ? "" : "s"}`
                      : "Assign plots"}
                </button>
              </div>
            </form>
          </div>
        )}
        {viewingLeadPlots && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1200,
              display: "grid",
              placeItems: "center",
              padding: 16,
              background: "rgba(15,23,42,.55)",
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="lead-view-plots-title"
              className="card"
              style={{
                width: "min(520px, 100%)",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: "1.5rem",
                background: "var(--modal-bg, var(--surface-color))",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  marginBottom: 16,
                }}
              >
                <div>
                  <h2 id="lead-view-plots-title" style={{ margin: 0 }}>
                    Assigned plots
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {viewingLeadPlots.lead.name || "Lead"}
                  </p>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {!isTransportWorkflowLocked(viewingLeadPlots.pickupStatus) &&
                    viewingLeadPlots.plots.some(
                      (plot) =>
                        plot.id &&
                        !isPurchasedCustomerPlot(
                          plot,
                          viewingLeadPlots.customer,
                          viewingLeadPlots.pickupStatus,
                        ),
                    ) && (
                      <button
                        type="button"
                        className="btn-secondary"
                        aria-label={`Edit assigned plots for ${viewingLeadPlots.lead.name || "lead"}`}
                        onClick={openLeadPlotReplacement}
                      >
                        <Pencil size={13} /> Edit
                      </button>
                    )}
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label="Close assigned plots"
                    onClick={() => setViewingLeadPlots(null)}
                  >
                    <X size={17} />
                  </button>
                </div>
              </div>
              <div
                aria-label="Assigned plot list"
                style={{ display: "grid", gap: 10 }}
              >
                {viewingLeadPlots.plots.map((plot) => (
                  <div
                    key={plot.id || `${plot.name}-${plot.plotNumber}`}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      padding: ".8rem",
                      border: "1px solid var(--border-color)",
                      borderRadius: 10,
                    }}
                  >
                    <span>
                      <strong>{plot.name || "Plot"}</strong>
                      <small
                        style={{
                          display: "block",
                          marginTop: 3,
                          color: "var(--text-secondary)",
                        }}
                      >
                        {plot.plotNumber
                          ? `Plot ${plot.plotNumber}`
                          : "Plot number unavailable"}
                      </small>
                    </span>
                    {plot.id &&
                    (isPurchasedCustomerPlot(
                      plot,
                      viewingLeadPlots.customer,
                      viewingLeadPlots.pickupStatus,
                    ) ||
                      isTransportWorkflowLocked(
                        viewingLeadPlots.pickupStatus,
                      )) ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        aria-label={`View selected plot ${plot.plotNumber || plot.name || "details"} for ${viewingLeadPlots.lead.name || "lead"}`}
                        onClick={() =>
                          setViewingLeadPlots((current) => ({
                            ...current,
                            selectedPlot: plot,
                          }))
                        }
                      >
                        <Eye size={12} /> View selected plot
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
              {viewingLeadPlots.selectedPlot && (
                <div
                  role="region"
                  aria-label="Selected plot details"
                  style={{
                    marginTop: 14,
                    padding: ".9rem",
                    border: "1px solid var(--border-color)",
                    borderRadius: 10,
                    background: "var(--subtle-bg, rgba(148,163,184,.08))",
                  }}
                >
                  <strong>Selected plot details</strong>
                  <div
                    style={{
                      display: "grid",
                      gap: 5,
                      marginTop: 8,
                      fontSize: ".82rem",
                    }}
                  >
                    <span>
                      Plot / Site:{" "}
                      {viewingLeadPlots.selectedPlot.name || "Not available"}
                    </span>
                    <span>
                      Plot number:{" "}
                      {viewingLeadPlots.selectedPlot.plotNumber ||
                        "Not available"}
                    </span>
                    <span>
                      Block:{" "}
                      {viewingLeadPlots.selectedPlot.block || "Not available"}
                    </span>
                    <span>
                      Address:{" "}
                      {viewingLeadPlots.selectedPlot.address || "Not available"}
                    </span>
                  </div>
                </div>
              )}
            </section>
          </div>
        )}
        {changingPlotAssignment && (
          <div
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1200,
              display: "grid",
              placeItems: "center",
              padding: 16,
              background: "rgba(15,23,42,.55)",
            }}
          >
            <form
              role="dialog"
              aria-modal="true"
              aria-labelledby="lead-change-plot-title"
              className="card"
              onSubmit={replaceLeadPlot}
              style={{
                width: "min(520px, 100%)",
                maxHeight: "90vh",
                overflowY: "auto",
                padding: "1.5rem",
                background: "var(--modal-bg, var(--surface-color))",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <div>
                  <h2 id="lead-change-plot-title" style={{ margin: 0 }}>
                    Edit assigned plots
                  </h2>
                  <p
                    style={{
                      margin: "4px 0 0",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {changingPlotAssignment.lead.name || "Lead"}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  aria-label="Close edit assigned plots"
                  onClick={closeLeadPlotReplacement}
                  disabled={changingPlotNumber}
                >
                  <X size={17} />
                </button>
              </div>
              <p style={{ color: "var(--text-secondary)", fontSize: ".84rem" }}>
                Select or deselect plots for this Plot / Site. Choosing a
                different Plot / Site replaces the previous assignments.
              </p>
              <label
                style={{
                  display: "grid",
                  gap: 6,
                  marginBottom: 12,
                  fontSize: ".82rem",
                  fontWeight: 700,
                }}
              >
                Plot / Site
                <select
                  className="input-field"
                  aria-label="Edit plot or site name"
                  value={editingLeadPlotName}
                  disabled={changingPlotNumber}
                  onChange={(event) => {
                    const name = event.target.value;
                    setEditingLeadPlotName(name);
                    setLeadReplacementPlotIds(
                      (changingPlotAssignment.plots || [])
                        .filter(
                          (plot) =>
                            String(plot.name || "")
                              .trim()
                              .toLowerCase() === name.trim().toLowerCase(),
                        )
                        .map((plot) => Number(plot.id)),
                    );
                  }}
                >
                  {editingLeadPlotNameOptions.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <div
                role="group"
                aria-label="Assigned and available plots"
                style={{ display: "grid", gap: 8 }}
              >
                {(changingPlotAssignment.plots || [])
                  .filter(
                    (plotOption) =>
                      String(plotOption.name || "")
                        .trim()
                        .toLowerCase() ===
                      editingLeadPlotName.trim().toLowerCase(),
                  )
                  .map((plotOption) => {
                    const locked = isPurchasedCustomerPlot(
                      plotOption,
                      changingPlotAssignment.customer,
                      changingPlotAssignment.pickupStatus,
                    );
                    return (
                      <label
                        key={`assigned-${plotOption.id}`}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: ".75rem",
                          border: "1px solid var(--border-color)",
                          borderRadius: 10,
                        }}
                      >
                        <input
                          type="checkbox"
                          value={plotOption.id}
                          checked={leadReplacementPlotIds.includes(
                            Number(plotOption.id),
                          )}
                          disabled={changingPlotNumber || locked}
                          onChange={(event) =>
                            toggleLeadReplacementPlot(
                              plotOption.id,
                              event.target.checked,
                            )
                          }
                        />
                        <span>
                          <strong>Plot {plotOption.plotNumber}</strong>
                          {plotOption.block && (
                            <small
                              style={{
                                display: "block",
                                color: "var(--text-secondary)",
                              }}
                            >
                              Block {plotOption.block}
                            </small>
                          )}
                          <small
                            style={{
                              display: "block",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {plotOption.name || "Plot"} ·{" "}
                            {locked ? "Purchased" : "Assigned"}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                {replacementPlotChoices
                  .filter(({ canSelect }) => canSelect)
                  .map(({ plot: plotOption }) => {
                    const checked = leadReplacementPlotIds.includes(
                      Number(plotOption.id),
                    );
                    return (
                      <label
                        key={`available-${plotOption.id}`}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: ".75rem",
                          border: "1px solid var(--border-color)",
                          borderRadius: 10,
                        }}
                      >
                        <input
                          type="checkbox"
                          value={plotOption.id}
                          checked={checked}
                          disabled={changingPlotNumber}
                          onChange={(event) =>
                            toggleLeadReplacementPlot(
                              plotOption.id,
                              event.target.checked,
                            )
                          }
                        />
                        <span>
                          <strong>Plot {plotOption.plotNumber}</strong>
                          <small
                            style={{
                              display: "block",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {plotOption.name || "Plot"}
                            {plotOption.block
                              ? ` · Block ${plotOption.block}`
                              : ""}{" "}
                            · Available
                          </small>
                        </span>
                      </label>
                    );
                  })}
                {!replacementPlotChoices.some(({ canSelect }) => canSelect) && (
                  <div
                    style={{
                      padding: "1rem",
                      border: "1px dashed var(--border-color)",
                      borderRadius: 10,
                    }}
                  >
                    No additional plots are currently available.
                  </div>
                )}
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 10,
                  marginTop: 18,
                }}
              >
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={closeLeadPlotReplacement}
                  disabled={changingPlotNumber}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!hasLeadPlotChanges || changingPlotNumber}
                >
                  {changingPlotNumber ? "Saving…" : "Save changes"}
                </button>
              </div>
            </form>
          </div>
        )}
        <WellnessLeadCallDialog
          lead={wellnessCall.target}
          onClose={wellnessCall.close}
        />
        {headerMenuState &&
          headerMenuRect &&
          createPortal(
            <>
              <div
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 1094,
                  background: "transparent",
                }}
                onMouseDown={closeHeaderMenu}
              />
              <div
                role="menu"
                aria-label={`${headerMenuState.label} column menu`}
                onMouseDown={(e) => e.stopPropagation()}
                style={{
                  position: "fixed",
                  left: headerMenuLeft,
                  top: headerMenuOpenUp ? undefined : headerMenuTop,
                  bottom: headerMenuOpenUp ? headerMenuBottom : undefined,
                  width: headerMenuWidth,
                  maxHeight: headerMenuMaxHeight,
                  overflowY: "auto",
                  zIndex: 1095,
                  background: "var(--bg-color)",
                  border: "1px solid var(--border-color)",
                  borderRadius: 12,
                  boxShadow: "0 12px 32px rgba(0,0,0,0.25)",
                  padding: "0.35rem",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "0.5rem",
                    padding: "0.25rem 0.4rem 0.45rem",
                    borderBottom: "1px solid var(--border-color)",
                    marginBottom: "0.25rem",
                  }}
                >
                  <strong
                    style={{
                      fontSize: "0.85rem",
                      color: "var(--text-primary)",
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {headerMenuState.label}
                  </strong>
                  <button
                    type="button"
                    onClick={closeHeaderMenu}
                    aria-label="Close column menu"
                    style={{
                      ...actionIconBtn,
                      width: 26,
                      height: 26,
                      padding: 0,
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <X size={14} />
                  </button>
                </div>
                {(!isGeneric ||
                  GENERIC_LEAD_SERVER_SORT_KEYS.has(headerMenuState.key)) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setSortConfig({
                          key: headerMenuState.key,
                          direction: "asc",
                        });
                        closeHeaderMenu();
                      }}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.55rem",
                        padding: "0.55rem 0.45rem",
                        border: "none",
                        background: "transparent",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        borderRadius: 8,
                        fontSize: "0.88rem",
                        textAlign: "left",
                      }}
                      className="table-row-hover"
                    >
                      <ChevronUp size={15} />
                      <span>Sort ascending A to Z</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSortConfig({
                          key: headerMenuState.key,
                          direction: "desc",
                        });
                        closeHeaderMenu();
                      }}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: "0.55rem",
                        padding: "0.55rem 0.45rem",
                        border: "none",
                        background: "transparent",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        borderRadius: 8,
                        fontSize: "0.88rem",
                        textAlign: "left",
                      }}
                      className="table-row-hover"
                    >
                      <ChevronDown size={15} />
                      <span>Sort descending Z to A</span>
                    </button>
                  </>
                )}
                {isGeneric && !headerMenuState.fixedExtra && (
                  <>
                    <button
                      type="button"
                      onClick={() => setHeaderMenuSubmenu({ side: "right" })}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "0.55rem",
                        padding: "0.55rem 0.45rem",
                        border: "none",
                        background: "transparent",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                        borderRadius: 8,
                        fontSize: "0.88rem",
                        textAlign: "left",
                      }}
                      className="table-row-hover"
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "0.55rem",
                        }}
                      >
                        <Plus size={15} />
                        <span>Add column to the right</span>
                      </span>
                      <ChevronRight size={14} />
                    </button>
                    {headerMenuState.key !== "name" && (
                      <button
                        type="button"
                        onClick={() => setHeaderMenuSubmenu({ side: "left" })}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "0.55rem",
                          padding: "0.55rem 0.45rem",
                          border: "none",
                          background: "transparent",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          borderRadius: 8,
                          fontSize: "0.88rem",
                          textAlign: "left",
                        }}
                        className="table-row-hover"
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.55rem",
                          }}
                        >
                          <Plus size={15} />
                          <span>Add column to the left</span>
                        </span>
                        <ChevronLeft size={14} />
                      </button>
                    )}
                    {headerMenuState.key !== "name" && (
                      <button
                        type="button"
                        onClick={() => {
                          collapseColumn(headerMenuState.key);
                          closeHeaderMenu();
                        }}
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: "0.55rem",
                          padding: "0.55rem 0.45rem",
                          border: "none",
                          background: "transparent",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          borderRadius: 8,
                          fontSize: "0.88rem",
                          textAlign: "left",
                        }}
                        className="table-row-hover"
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "0.55rem",
                          }}
                        >
                          <ChevronLeft size={15} />
                          <span>
                            {columnLayout.collapsed?.[headerMenuState.key]
                              ? "Expand column"
                              : "Collapse column"}
                          </span>
                        </span>
                      </button>
                    )}
                    {headerMenuState.key !== "name" && (
                      <button
                        type="button"
                        onClick={() =>
                          removeColumnFromTable(headerMenuState.key)
                        }
                        style={{
                          width: "100%",
                          display: "flex",
                          alignItems: "center",
                          gap: "0.55rem",
                          padding: "0.55rem 0.45rem",
                          border: "none",
                          background: "transparent",
                          color: "var(--text-primary)",
                          cursor: "pointer",
                          borderRadius: 8,
                          fontSize: "0.88rem",
                          textAlign: "left",
                        }}
                        className="table-row-hover"
                      >
                        <X size={15} />
                        <span>Remove column</span>
                      </button>
                    )}
                  </>
                )}
                {isGeneric && (
                  <button
                    type="button"
                    onClick={openColumnPickerFromMenu}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: "0.55rem",
                      padding: "0.55rem 0.45rem",
                      border: "none",
                      background: "transparent",
                      color: "var(--text-primary)",
                      cursor: "pointer",
                      borderRadius: 8,
                      fontSize: "0.88rem",
                      textAlign: "left",
                    }}
                    className="table-row-hover"
                  >
                    <SlidersHorizontal size={15} />
                    <span>Edit all columns</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!headerMenuState.customField) return;
                    openRenameField();
                    closeHeaderMenu();
                  }}
                  disabled={!headerMenuState.customField}
                  title={
                    headerMenuState.customField
                      ? "Rename field"
                      : "Available for custom fields only"
                  }
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    gap: "0.55rem",
                    padding: "0.55rem 0.45rem",
                    border: "none",
                    background: "transparent",
                    color: "var(--text-primary)",
                    cursor: headerMenuState.customField
                      ? "pointer"
                      : "not-allowed",
                    borderRadius: 8,
                    fontSize: "0.88rem",
                    textAlign: "left",
                    opacity: headerMenuState.customField ? 1 : 0.45,
                  }}
                  className="table-row-hover"
                >
                  <Pencil size={15} />
                  <span>Rename field</span>
                </button>
                {getHeaderFilterConfig(headerMenuState) && (
                  <button
                    type="button"
                    onClick={() => openHeaderFilter(headerMenuState)}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: "0.55rem",
                      padding: "0.55rem 0.45rem",
                      border: "none",
                      background: "transparent",
                      color: "var(--text-primary)",
                      cursor: "pointer",
                      borderRadius: 8,
                      fontSize: "0.88rem",
                      textAlign: "left",
                    }}
                    className="table-row-hover"
                  >
                    <Filter size={15} />
                    <span>Add as filter</span>
                  </button>
                )}
                {headerMenuSubmenu &&
                  isGeneric &&
                  !headerMenuState.fixedExtra && (
                    <div
                      role="menu"
                      aria-label={`${headerMenuState.label} add column submenu`}
                      onMouseDown={(e) => e.stopPropagation()}
                      style={{
                        position: "fixed",
                        left: headerSubmenuActualLeft,
                        top: headerMenuOpenUp ? undefined : headerMenuTop,
                        bottom: headerMenuOpenUp ? headerMenuBottom : undefined,
                        width: headerSubmenuWidth,
                        maxHeight: headerSubmenuMaxHeight,
                        overflowY: "auto",
                        zIndex: 1096,
                        background: "var(--bg-color)",
                        border: "1px solid var(--border-color)",
                        borderRadius: 12,
                        boxShadow: "0 12px 32px rgba(0,0,0,0.25)",
                        padding: "0.35rem",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "0.5rem",
                          padding: "0.25rem 0.4rem 0.45rem",
                          borderBottom: "1px solid var(--border-color)",
                          marginBottom: "0.25rem",
                        }}
                      >
                        <strong
                          style={{
                            fontSize: "0.85rem",
                            color: "var(--text-primary)",
                          }}
                        >
                          Select field
                        </strong>
                        <button
                          type="button"
                          onClick={openColumnPickerFromMenu}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "var(--accent-color)",
                            cursor: "pointer",
                            fontSize: "0.8rem",
                            fontWeight: 600,
                          }}
                        >
                          Edit all columns
                        </button>
                      </div>
                      <div style={{ padding: "0.4rem 0.45rem 0.35rem" }}>
                        <div style={{ position: "relative" }}>
                          <Search
                            size={14}
                            style={{
                              position: "absolute",
                              left: "0.6rem",
                              top: "50%",
                              transform: "translateY(-50%)",
                              color: "var(--text-secondary)",
                            }}
                          />
                          <input
                            value={headerMenuSearch}
                            onChange={(e) =>
                              setHeaderMenuSearch(e.target.value)
                            }
                            placeholder="Search fields..."
                            aria-label="Search column fields"
                            className="input-field"
                            style={{
                              padding: "0.4rem 0.6rem 0.4rem 1.9rem",
                              fontSize: "0.85rem",
                            }}
                          />
                        </div>
                      </div>
                      <div style={{ overflowY: "auto", maxHeight: "280px" }}>
                        {(leadColumnCatalog.length === 0
                          ? []
                          : leadColumnCatalog
                        )
                          .filter((column) => column.key !== "name")
                          .filter(
                            (column) => column.key !== headerMenuState.key,
                          )
                          .filter((column) => {
                            const term = headerMenuSearch.trim().toLowerCase();
                            if (!term) return true;
                            return (
                              column.label.toLowerCase().includes(term) ||
                              column.key.toLowerCase().includes(term)
                            );
                          })
                          .map((column) => (
                            <button
                              type="button"
                              key={column.key}
                              onClick={() =>
                                addColumnAdjacent(
                                  headerMenuState.key,
                                  headerMenuSubmenu.side,
                                  column.key,
                                )
                              }
                              style={{
                                width: "100%",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: "0.5rem",
                                padding: "0.5rem 0.45rem",
                                border: "none",
                                background: "transparent",
                                color: "var(--text-primary)",
                                cursor: "pointer",
                                borderRadius: 8,
                                fontSize: "0.88rem",
                                textAlign: "left",
                              }}
                              className="table-row-hover"
                            >
                              <span
                                style={{
                                  minWidth: 0,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                }}
                              >
                                {column.label}
                              </span>
                              {currentVisibleLeadColumns.includes(
                                column.key,
                              ) && (
                                <span
                                  style={{
                                    fontSize: "0.72rem",
                                    color: "var(--text-secondary)",
                                    flexShrink: 0,
                                  }}
                                >
                                  Visible
                                </span>
                              )}
                            </button>
                          ))}
                        {leadColumnCatalog.length === 0 && (
                          <div
                            style={{
                              padding: "0.75rem 0.45rem",
                              color: "var(--text-secondary)",
                              fontSize: "0.85rem",
                            }}
                          >
                            Loading fields...
                          </div>
                        )}
                        {leadColumnCatalog.length > 0 &&
                          leadColumnCatalog
                            .filter((column) => column.key !== "name")
                            .filter(
                              (column) => column.key !== headerMenuState.key,
                            )
                            .filter((column) => {
                              const term = headerMenuSearch
                                .trim()
                                .toLowerCase();
                              if (!term) return true;
                              return (
                                column.label.toLowerCase().includes(term) ||
                                column.key.toLowerCase().includes(term)
                              );
                            }).length === 0 && (
                            <div
                              style={{
                                padding: "0.75rem 0.45rem",
                                color: "var(--text-secondary)",
                                fontSize: "0.85rem",
                              }}
                            >
                              No matching fields.
                            </div>
                          )}
                      </div>
                    </div>
                  )}
              </div>
            </>,
            document.body,
          )}
        {headerFilterRequest && (
          <FilterPanel
            fieldsUrl={includesAllCrmStatuses ? "/api/contacts/filter-fields" : "/api/contacts/filter-fields?status=Lead"}
            valuesUrl={(field) =>
              includesAllCrmStatuses
                ? `/api/contacts/filter-values/${field}?includeCrmStatuses=true`
                : `/api/contacts/filter-values/${field}?status=Lead`
            }
            filters={advancedFilters}
            onChange={(filters) => {
              setAdvancedFilters(filters);
              if (isTravel) setLeadsPage(0);
            }}
            fieldKey={headerFilterRequest.fieldKey}
            fieldLabel={headerFilterRequest.label}
            fieldKind={headerFilterRequest.kind}
            autoOpen
            hideTrigger
            showSelectedFilters={false}
            showCountBadge={false}
            onClose={() => setHeaderFilterRequest(null)}
            allowedValueOptions={isGeneric ? { status: genericLeadStatuses.options } : undefined}
          />
        )}
        {renameFieldState && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Rename ${renameFieldState.label || "field"}`}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                setRenameFieldState(null);
              }
            }}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 1097,
              background: "rgba(0,0,0,0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "1rem",
            }}
          >
            <div
              className="card"
              onMouseDown={(e) => e.stopPropagation()}
              style={{
                width: "min(420px, 100%)",
                background: "var(--bg-color)",
                borderRadius: 12,
                boxShadow: "0 16px 36px rgba(0,0,0,0.3)",
                overflow: "hidden",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "0.75rem",
                  padding: "1rem 1rem 0.75rem",
                  borderBottom: "1px solid var(--border-color)",
                }}
              >
                <strong style={{ fontSize: "0.95rem" }}>Rename field</strong>
                <button
                  type="button"
                  onClick={() => setRenameFieldState(null)}
                  aria-label="Close rename dialog"
                  style={actionIconBtn}
                >
                  <X size={14} />
                </button>
              </div>
              <div style={{ padding: "1rem" }}>
                <label
                  htmlFor="rename-field-label"
                  style={{
                    display: "block",
                    marginBottom: "0.4rem",
                    color: "var(--text-secondary)",
                    fontSize: "0.85rem",
                  }}
                >
                  Field label
                </label>
                <input
                  id="rename-field-label"
                  className="input-field"
                  value={renameFieldState.label}
                  onChange={(e) =>
                    setRenameFieldState((prev) => ({
                      ...(prev || {}),
                      label: e.target.value,
                    }))
                  }
                  style={{ width: "100%" }}
                />
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "0.5rem",
                  padding: "0 1rem 1rem",
                }}
              >
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setRenameFieldState(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={renameCustomField}
                  disabled={!renameFieldState.label.trim()}
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        )}
        {!loading && filteredLeads.length > 0 && (
          <div
            className="leads-pagination-footer"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.75rem",
              flexWrap: "wrap",
              padding: "0.75rem 7.5rem 0.75rem 1rem",
              borderTop: "1px solid var(--border-color)",
              background: "var(--surface-color)",
              position: "relative",
              zIndex: 2,
              // Generic CRM only: pagination renders BELOW the table
              // (toolbar → table → pagination via flex order) as its own
              // bar card. Other verticals keep the footer below the table.
              ...(isGeneric
                ? {
                    order: 3,
                    border: "1px solid var(--border-color)",
                    borderRadius: "12px",
                  }
                : null),
            }}
          >
            <span
              style={{
                color: "var(--text-secondary)",
                fontSize: "0.8125rem",
                whiteSpace: "nowrap",
              }}
            >
              Showing {pageStart}-{pageEnd} of{" "}
              {isGeneric ? leadPagination.total : filteredLeads.length}
            </span>
            <div
              className="leads-pagination-controls"
              style={{
                display: "flex",
                alignItems: "center",
                gap: "0.5rem",
                flexWrap: "wrap",
              }}
            >
              <div
                className="leads-pagination-page-size"
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                  flexWrap: "wrap",
                }}
              >
                <label
                  htmlFor="leads-page-size"
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.8125rem",
                  }}
                >
                  Rows
                </label>
                <select
                  id="leads-page-size"
                  ref={leadsPageSizeSelectRef}
                  value={pageSizeSelectValue}
                  onChange={(e) => {
                    if (e.target.value === "custom") {
                      setCustomLeadsPageSizeDraft(
                        hasCustomLeadsPageSize
                          ? String(currentLeadsPageSize)
                          : "",
                      );
                      setCustomLeadsPageSizeError("");
                      setCustomLeadsPageSizeOpen(true);
                      return;
                    }
                    const nextPageSize = Number(e.target.value);
                    if (isGeneric) {
                      setGenericLeadsPageSize(nextPageSize);
                    } else {
                      setLeadsPageSize(nextPageSize);
                    }
                    setCustomLeadsPageSizeOpen(false);
                    setCustomLeadsPageSizeError("");
                    setLeadsPage(0);
                  }}
                  className="input-field"
                  style={{
                    width: "auto",
                    minWidth: "4.5rem",
                    padding: "0.35rem 0.5rem",
                    fontSize: "0.8125rem",
                  }}
                  aria-label="Rows per page"
                >
                  {leadsPageSizeOptions.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                  <option value="custom">
                    {hasCustomLeadsPageSize
                      ? `Custom (${currentLeadsPageSize})`
                      : "Custom"}
                  </option>
                </select>
                {customLeadsPageSizeOpen && (
                  <form
                    onSubmit={applyCustomLeadsPageSize}
                    aria-label="Set custom rows per page"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.35rem",
                      flexWrap: "wrap",
                    }}
                  >
                    <label
                      htmlFor="leads-custom-page-size"
                      style={{
                        color: "var(--text-secondary)",
                        fontSize: "0.8125rem",
                      }}
                    >
                      Custom
                    </label>
                    <input
                      id="leads-custom-page-size"
                      autoFocus
                      type="number"
                      min="1"
                      max={MAX_LEADS_PAGE_SIZE}
                      step="1"
                      inputMode="numeric"
                      value={customLeadsPageSizeDraft}
                      onChange={(e) => {
                        setCustomLeadsPageSizeDraft(e.target.value);
                        setCustomLeadsPageSizeError("");
                      }}
                      placeholder="Rows"
                      aria-label="Custom rows per page"
                      style={{
                        width: "4.5rem",
                        padding: "0.35rem 0.4rem",
                        textAlign: "center",
                        border: "1px solid var(--border-color)",
                        borderRadius: 6,
                        background: "var(--input-bg)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <button
                      type="submit"
                      className="btn-secondary"
                      style={{ padding: "0.35rem 0.55rem" }}
                    >
                      Apply
                    </button>
                    {customLeadsPageSizeError && (
                      <span
                        role="alert"
                        style={{
                          flexBasis: "100%",
                          color: "var(--danger-color, #dc2626)",
                          fontSize: "0.75rem",
                        }}
                      >
                        {customLeadsPageSizeError}
                      </span>
                    )}
                  </form>
                )}
                {hasCustomLeadsPageSize && !customLeadsPageSizeOpen && (
                  <button
                    type="button"
                    className="btn-secondary"
                    aria-label="Change custom rows per page"
                    onClick={() => {
                      const select = leadsPageSizeSelectRef.current;
                      if (!select) return;
                      select.focus();
                      if (typeof select.showPicker === "function") {
                        select.showPicker();
                      } else {
                        select.click();
                      }
                    }}
                    style={{ padding: "0.35rem 0.55rem" }}
                  >
                    Change
                  </button>
                )}
              </div>
              <div
                className="leads-pagination-navigation"
                style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}
              >
                <button
                  type="button"
                  title="Previous page"
                  aria-label="Previous page"
                  onClick={() => changeLeadsPage(currentLeadsPage - 1)}
                  disabled={currentLeadsPage === 0}
                  style={{
                    ...actionIconBtn,
                    opacity: currentLeadsPage === 0 ? 0.45 : 1,
                  }}
                >
                  <ChevronLeft size={16} />
                </button>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    goToLeadsPage();
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.35rem",
                  }}
                >
                  <label
                    htmlFor="leads-page-number"
                    style={{
                      color: "var(--text-secondary)",
                      fontSize: "0.8125rem",
                    }}
                  >
                    Page
                  </label>
                  <input
                    id="leads-page-number"
                    type="number"
                    min="1"
                    max={leadsPageCount}
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value)}
                    onBlur={goToLeadsPage}
                    style={{
                      width: "4.5rem",
                      minWidth: "4.5rem",
                      flexShrink: 0,
                      boxSizing: "border-box",
                      padding: "0.35rem 0.4rem",
                      textAlign: "center",
                      border: "1px solid var(--border-color)",
                      borderRadius: 6,
                      background: "var(--input-bg)",
                      color: "var(--text-primary)",
                    }}
                    aria-label="Page number"
                  />
                  <span
                    style={{
                      color: "var(--text-secondary)",
                      fontSize: "0.8125rem",
                    }}
                  >
                    of {leadsPageCount}
                  </span>
                </form>
                <button
                  type="button"
                  title="Next page"
                  aria-label="Next page"
                  onClick={() => changeLeadsPage(currentLeadsPage + 1)}
                  disabled={currentLeadsPage >= leadsPageCount - 1}
                  style={{
                    ...actionIconBtn,
                    opacity: currentLeadsPage >= leadsPageCount - 1 ? 0.45 : 1,
                  }}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {tableNoteLead && createPortal(
        <div
          className="lead-note-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Add note"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !tableNoteSaving) setTableNoteLead(null);
          }}
        >
          <div className="lead-note-composer" onMouseDown={(event) => event.stopPropagation()}>
            <div className="lead-note-header">
              <h2>Add note</h2>
              <button type="button" className="lead-note-icon-button" aria-label="Close" disabled={tableNoteSaving} onClick={() => setTableNoteLead(null)}><X size={18} /></button>
            </div>
            <div className="lead-note-related">Lead: <strong>{tableNoteLead.name || "Unnamed lead"}</strong></div>
            <input ref={tableNoteImageInputRef} type="file" accept="image/*" hidden aria-hidden="true" onChange={handleTableNoteImage} />
            <div
              ref={tableNoteEditorRef}
              className="lead-note-editor"
              contentEditable={!tableNoteSaving}
              suppressContentEditableWarning
              onPaste={handleTableNotePaste}
              data-placeholder="Start typing your note..."
              role="textbox"
              aria-label="Note content"
            />
            <div className="lead-note-toolbar" aria-label="Note formatting">
              <select aria-label="Font size" defaultValue="3" onChange={(event) => formatTableNote("fontSize", event.target.value)}>
                <option value="2">12</option><option value="3">14</option><option value="4">16</option><option value="5">18</option>
              </select>
              <button type="button" onClick={() => formatTableNote("bold")} aria-label="Bold"><strong>B</strong></button>
              <button type="button" onClick={() => formatTableNote("italic")} aria-label="Italic"><em>I</em></button>
              <button type="button" onClick={() => formatTableNote("underline")} aria-label="Underline"><u>U</u></button>
              <button type="button" onClick={() => formatTableNote("justifyLeft")} aria-label="Align left">≡</button>
              <button type="button" onClick={() => formatTableNote("justifyCenter")} aria-label="Align center">☰</button>
              <button type="button" onClick={() => formatTableNote("justifyRight")} aria-label="Align right"><AlignRight size={15} /></button>
              <button type="button" onMouseDown={openTableNoteImagePicker} aria-label="Insert image" disabled={tableNoteImageUploading} title={tableNoteImageUploading ? "Uploading image..." : "Insert image"}><ImageIcon size={15} /></button>
            </div>
            <div className="lead-note-actions">
              <button type="button" className="btn-secondary" disabled={tableNoteSaving} onClick={() => setTableNoteLead(null)}>Cancel</button>
              <button type="button" className="btn-primary" disabled={tableNoteSaving || tableNoteImageUploading} onClick={saveTableNote}>{tableNoteImageUploading ? "Uploading…" : tableNoteSaving ? "Saving…" : "Done"}</button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {previewLeadCurrent && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewLead(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.45)",
            display: "flex",
            justifyContent: "flex-end",
            zIndex: 1000,
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Lead preview"
        >
          <aside
            className="card"
            style={{
              width: "min(520px, 100vw)",
              height: "100vh",
              overflowY: "auto",
              borderRadius: 0,
              background: "var(--bg-color)",
              color: "var(--text-primary)",
              padding: "1.25rem",
              boxShadow: "-18px 0 40px rgba(15, 23, 42, 0.28)",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: "1rem",
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.78rem",
                  }}
                >
                  {isTravel ? "Contact preview" : "Lead preview"}
                </div>
                <h2 style={{ margin: "0.2rem 0 0", fontSize: "1.25rem" }}>
                  {previewLeadCurrent.name || "Unnamed lead"}
                </h2>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.85rem",
                  }}
                >
                  {previewLeadCurrent.title ||
                    previewLeadCurrent.company ||
                    "No title or company yet"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewLead(null)}
                aria-label="Close lead preview"
                style={actionIconBtn}
              >
                <X size={16} />
              </button>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
                gap: "0.75rem",
                marginTop: "1rem",
              }}
            >
              <div className="card" style={{ padding: "0.85rem" }}>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.72rem",
                  }}
                >
                  {isTravel ? "Status" : "Score"}
                </div>
                <strong>
                  {isTravel
                    ? previewLeadCurrent.status || "Lead"
                    : `${previewLeadCurrent.aiScore ?? 0}/100`}
                </strong>
              </div>
              <div className="card" style={{ padding: "0.85rem" }}>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.72rem",
                  }}
                >
                  {isTravel ? "Assigned" : "Source"}
                </div>
                <strong>
                  {isTravel
                    ? previewLeadCurrent.assignedTo?.name ||
                      previewLeadCurrent.assignedTo?.email ||
                      "Unassigned"
                    : leadSourceLabel(previewLeadCurrent, isGeneric)}
                </strong>
              </div>
              <div className="card" style={{ padding: "0.85rem" }}>
                <div
                  style={{
                    color: "var(--text-secondary)",
                    fontSize: "0.72rem",
                  }}
                >
                  {isTravel ? "Score" : "Assigned"}
                </div>
                <strong>
                  {isTravel
                    ? `${previewLeadCurrent.aiScore ?? 0}/100`
                    : previewLeadCurrent.assignedTo?.name ||
                      previewLeadCurrent.assignedTo?.email ||
                      "Unassigned"}
                </strong>
              </div>
            </div>

            {isGeneric && (
              <div
                style={{
                  marginTop: "1rem",
                  padding: "0.85rem",
                  border: "1px solid var(--border-color)",
                  borderRadius: 8,
                  background: "var(--surface-color)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "0.75rem",
                  }}
                >
                  <span
                    style={{
                      color: "var(--text-secondary)",
                      fontSize: "0.8rem",
                    }}
                  >
                    Callified status
                  </span>
                  <span
                    style={{
                      padding: "0.2rem 0.65rem",
                      borderRadius: "999px",
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      background: previewStatus?.bg,
                      color: previewStatus?.color,
                    }}
                  >
                    {previewStatus?.label || "New"}
                  </span>
                </div>
                <div
                  style={{
                    marginTop: "0.6rem",
                    color: "var(--text-secondary)",
                    fontSize: "0.85rem",
                  }}
                >
                  Campaign: {previewCampaign?.name || "Not assigned"}
                </div>
              </div>
            )}

            <div
              style={{
                display: "flex",
                gap: "0.5rem",
                flexWrap: "wrap",
                marginTop: "1rem",
              }}
            >
              <>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => openLeadDetail(previewLeadCurrent)}
                >
                  Open full detail
                </button>
              </>
              {canLeadUpdate && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      openEdit(previewLeadCurrent);
                      setPreviewLead(null);
                    }}
                  >
                    {isTravel ? "Edit contact" : "Edit lead"}
                  </button>
                  {isTravel && <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => handleConvert(previewLeadCurrent.id)}
                  >
                    Convert to Prospect
                  </button>}
                </>
              )}
            </div>

            <section style={{ marginTop: "1.25rem" }}>
              <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>
                Contact information
              </h3>
              {[
                ["Email", previewLeadCurrent.email],
                ["Phone", previewLeadCurrent.phone],
                [isTravel ? "School Name" : "Company", previewLeadCurrent.company],
                ["Title", previewLeadCurrent.title],
                ["Created", formatDate(previewLeadCurrent.createdAt)],
              ].map(([label, value]) => (
                <div
                  key={label}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "120px minmax(0, 1fr)",
                    gap: "0.75rem",
                    padding: "0.6rem 0",
                    borderBottom: "1px solid var(--border-color)",
                  }}
                >
                  <span
                    style={{
                      color: "var(--text-secondary)",
                      fontSize: "0.82rem",
                    }}
                  >
                    {label}
                  </span>
                  <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    {value || (
                      <span style={{ color: "var(--text-secondary)" }}>
                        Not set
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </section>

            {customFieldDefs.length > 0 && (
              <section style={{ marginTop: "1.25rem" }}>
                <h3 style={{ margin: "0 0 0.75rem", fontSize: "0.95rem" }}>
                  Custom fields
                </h3>
                {customFieldDefs.map((field) => {
                  const value =
                    previewLeadCurrent.customFields?.[field.fieldKey];
                  const display = Array.isArray(value)
                    ? value.join(", ")
                    : value;
                  return (
                    <div
                      key={field.id}
                      style={{
                        display: "grid",
                        gridTemplateColumns: "120px minmax(0, 1fr)",
                        gap: "0.75rem",
                        padding: "0.6rem 0",
                        borderBottom: "1px solid var(--border-color)",
                      }}
                    >
                      <span
                        style={{
                          color: "var(--text-secondary)",
                          fontSize: "0.82rem",
                        }}
                      >
                        {field.label}
                      </span>
                      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                        {display || (
                          <span style={{ color: "var(--text-secondary)" }}>
                            Not set
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
              </section>
            )}
          </aside>
        </div>
      )}

      {/* #892  Create Lead drawer. Mounted only when `creating` is true.
            Close triggers: X button, ESC keypress (handled by the useEffect
            above), and clicking on the dark overlay outside the drawer body.
            The form fields + submit handler are unchanged from the previous
            inline form  only the trigger surface moved. */}
      {creating && createPortal(
        <div
          className={`create-lead-backdrop${isGeneric ? " create-lead-backdrop--generic" : ""}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) closeCreate();
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: isGeneric ? "rgba(240, 242, 245, 0.12)" : "var(--catalogue-modal-backdrop)",
            backdropFilter: isGeneric ? "blur(1px)" : "blur(4px)",
            WebkitBackdropFilter: isGeneric ? "blur(1px)" : "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Create Lead"
        >
          <div
            ref={createLeadModalRef}
            className={`card${isGeneric ? " create-lead-modal--generic" : ""}${isTravel ? " create-lead-modal--travel" : ""}`}
            style={{
              background: "var(--bg-color)",
              color: "var(--text-primary)",
              width: "100%",
              maxWidth: 480,
              maxHeight: "90vh",
              overflowY: "auto",
              padding: "1.5rem",
            }}
          >
            <div
              className={isGeneric ? "create-lead-modal__header" : undefined}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem",
              }}
            >
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                Create Lead
              </h3>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "0.5rem",
                }}
              >
                {isGeneric && (
                  <button
                    type="button"
                    className="btn-secondary create-lead-customize-fields"
                    onClick={() => setCreateLeadFieldsPickerOpen(true)}
                    aria-label="Customize Create Lead fields"
                    title="Choose which fields appear in this form"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.35rem",
                      padding: "0.35rem 0.55rem",
                      fontSize: "0.78rem",
                    }}
                  >
                    <SlidersHorizontal size={14} /> Customize fields
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeCreate}
                  aria-label="Close"
                  title="Close Create Lead"
                  style={{
                    background: "transparent",
                    border: "none",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                    padding: 4,
                  }}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            {/* #557: noValidate so the JS handler in handleCreateLead runs the
                  client-side validation (length caps, control-char rejection,
                  HTML strip, email shape). Native HTML5 validation would block
                  submit without giving us a chance to surface the targeted toasts. */}
            <form
              className={
                isGeneric
                  ? `create-lead-form--generic${createLeadVisibleFieldKeys.length > 6 ? " create-lead-form--scrollable" : ""}`
                  : isTravel
                    ? "create-lead-form--travel"
                    : undefined
              }
              onSubmit={handleCreateLead}
              noValidate
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.875rem",
              }}
            >
              <div
                className="create-lead-form__body"
                style={isGeneric ? undefined : { display: "contents" }}
              >
              <div>
                <label
                  htmlFor="create-lead-name"
                  style={createLeadFieldLabelStyle}
                >
                  {isGeneric ? "Name" : "Full Name"}
                  <span
                    aria-hidden="true"
                    className="required-mark"
                    style={requiredMarkStyle}
                  >
                    *
                  </span>
                </label>
                <input
                  id="create-lead-name"
                  type="text"
                  placeholder={isTravel ? "Full Name *" : isGeneric ? "Name" : "Full Name"}
                  required
                  maxLength={191}
                  className="input-field"
                  value={newLead.name}
                  aria-invalid={Boolean(createFieldErrors.name)}
                  aria-describedby={
                    createFieldErrors.name
                      ? "create-lead-name-error"
                      : undefined
                  }
                  onChange={(e) => handleChange("name", e.target.value)}
                />
                {createFieldErrors.name && (
                  <div
                    id="create-lead-name-error"
                    role="alert"
                    style={{
                      color: "#b42318",
                      fontSize: "0.8rem",
                      marginTop: "0.35rem",
                    }}
                  >
                    {createFieldErrors.name}
                  </div>
                )}
              </div>
              <div>
                <label
                  htmlFor="create-lead-email"
                  style={createLeadFieldLabelStyle}
                >
                  {isGeneric ? "Email" : "Email Address"}
                  {((isGeneric && createLeadRequiredFieldSet.has("email")) ||
                    (!isGeneric && !isWellness)) && (
                    <span
                      aria-hidden="true"
                      className="required-mark"
                      style={requiredMarkStyle}
                    >
                      *
                    </span>
                  )}
                </label>
                <input
                  id="create-lead-email"
                  type="email"
                  placeholder={
                    isWellness ||
                    (isGeneric && !createLeadRequiredFieldSet.has("email"))
                      ? "Email (optional)"
                      : isGeneric ? "Email" : "Email Address"
                  }
                  required={
                    !isWellness &&
                    (!isGeneric || createLeadRequiredFieldSet.has("email"))
                  }
                  maxLength={191}
                  className="input-field"
                  value={newLead.email}
                  onChange={(e) => handleChange("email", e.target.value)}
                />
              </div>
              {(!isGeneric || createLeadVisibleFieldSet.has("company")) && (
                <div>
                  <label
                    htmlFor="create-lead-company"
                    style={createLeadFieldLabelStyle}
                  >
                    {isTravel ? "School Name" : "Company"}
                    {isGeneric && createLeadRequiredFieldSet.has("company") && (
                      <span
                        aria-hidden="true"
                        className="required-mark"
                        style={requiredMarkStyle}
                      >
                        *
                      </span>
                    )}
                  </label>
                  <input
                    id="create-lead-company"
                    type="text"
                    placeholder={
                      isTravel
                        ? "School Name"
                        : "Company"
                    }
                    maxLength={191}
                    required={
                      isGeneric && createLeadRequiredFieldSet.has("company")
                    }
                    className="input-field"
                    value={newLead.company}
                    onChange={(e) => handleChange("company", e.target.value)}
                  />
                </div>
              )}
              {isGeneric && createLeadVisibleFieldSet.has("title") && (
                  <div>
                    <label
                      htmlFor="create-lead-title"
                      style={createLeadFieldLabelStyle}
                    >
                      Job Title
                      {isGeneric && createLeadRequiredFieldSet.has("title") && (
                        <span
                          aria-hidden="true"
                          className="required-mark"
                          style={requiredMarkStyle}
                        >
                          *
                        </span>
                      )}
                    </label>
                    <input
                      id="create-lead-title"
                      type="text"
                      placeholder="Job Title"
                      maxLength={200}
                      required={
                        isGeneric && createLeadRequiredFieldSet.has("title")
                      }
                      className="input-field"
                      value={newLead.title}
                      onChange={(e) => handleChange("title", e.target.value)}
                    />
                  </div>
                )}
              {isGeneric && createLeadVisibleFieldSet.has("website") && (
                <div>
                  <label
                    htmlFor="create-lead-website"
                    style={createLeadFieldLabelStyle}
                  >
                    Website URL
                    {createLeadRequiredFieldSet.has("website") && (
                      <span
                        aria-hidden="true"
                        className="required-mark"
                        style={requiredMarkStyle}
                      >
                        *
                      </span>
                    )}
                  </label>
                  <input
                    id="create-lead-website"
                    type="url"
                    placeholder="https://example.com"
                    maxLength={200}
                    required={createLeadRequiredFieldSet.has("website")}
                    className="input-field"
                    value={newLead.website || ""}
                    onChange={(e) => handleChange("website", e.target.value)}
                  />
                </div>
              )}
              {/* Phone field — required for wellness, optional for generic and travel. */}
              {(!isGeneric || createLeadVisibleFieldSet.has("phone")) && (
                <div>
                  {isTravel ? (
                    <div className="create-lead-travel-phone">
                      <IntlTelInput
                        ref={travelPhoneInputRef}
                        value={newLead.phone}
                        initialCountry="in"
                        countrySearch
                        separateDialCode
                        countrySelectorMode="DROPDOWN"
                        onOpenCountrySelector={handleTravelCountryOpen}
                        onCloseCountrySelector={handleTravelCountryClose}
                        uiTranslations={{
                          searchPlaceholder: "Search country or calling code",
                        }}
                        formatAsYouType
                        strictMode
                        loadUtils={() => import("intl-tel-input/utils")}
                        inputProps={{
                          className: "input-field travel-lead-phone-input",
                          placeholder: "Mobile number (optional)",
                          autoComplete: "tel-national",
                          "aria-label": "Mobile number (optional)",
                        }}
                        onChangeNumber={(value) => handleChange("phone", value)}
                        onChangeValidity={setTravelPhoneValid}
                      />
                    </div>
                  ) : (
                    <>
                      <label
                        htmlFor="create-lead-phone"
                        style={createLeadFieldLabelStyle}
                      >
                        Phone
                        {(isWellness ||
                          (isGeneric &&
                            createLeadRequiredFieldSet.has("phone"))) && (
                          <span
                            aria-hidden="true"
                            className="required-mark"
                            style={requiredMarkStyle}
                          >
                            *
                          </span>
                        )}
                      </label>
                      <div style={{ display: "flex", gap: "0.5rem" }}>
                        {isGeneric ? (
                          <SearchableSelect
                            ariaLabel="Country code"
                            value={newLead.countryCode}
                            placeholder="Code"
                            allowClear={false}
                            options={COUNTRY_CODES.map((cc) => ({
                              value: cc.code,
                              label: `${cc.flag} ${cc.code}`,
                              hint: cc.country,
                              keywords: `${cc.code} ${cc.country} ${cc.iso}`,
                            }))}
                            onChange={(value) => {
                              genericPhoneCountryUserChangedRef.current = true;
                              handleChange("countryCode", value);
                            }}
                            style={{ color: "#111827", caretColor: "#111827" }}
                            wrapperStyle={{ width: "120px", flexShrink: 0 }}
                          />
                        ) : (
                          <select
                            className="input-field"
                            value={newLead.countryCode}
                            onChange={(e) =>
                              handleChange("countryCode", e.target.value)
                            }
                            style={{ width: "100px" }}
                          >
                            {COUNTRY_CODES.map((cc) => (
                              <option key={cc.code} value={cc.code}>
                                {cc.code}
                              </option>
                            ))}
                          </select>
                        )}
                        <input
                          id="create-lead-phone"
                          type="tel"
                          placeholder={
                            isWellness
                              ? "Phone (10-digit mobile, e.g. 9876543210)"
                              : isGeneric
                                ? `Phone (${getLeadPhoneRule(newLead.countryCode).join("-")} digits${createLeadRequiredFieldSet.has("phone") ? "" : ", optional"})`
                                : "Phone (optional)"
                          }
                          required={
                            isWellness ||
                            (isGeneric &&
                              createLeadRequiredFieldSet.has("phone"))
                          }
                          inputMode={isGeneric ? "numeric" : undefined}
                          pattern={isGeneric ? "[0-9]*" : undefined}
                          minLength={
                            isGeneric
                              ? getLeadPhoneRule(newLead.countryCode)[0]
                              : undefined
                          }
                          maxLength={
                            isGeneric
                              ? getLeadPhoneRule(newLead.countryCode)[1]
                              : undefined
                          }
                          className="input-field"
                          value={newLead.phone}
                          aria-invalid={Boolean(createFieldErrors.phone)}
                          aria-describedby={
                            createFieldErrors.phone
                              ? "create-lead-phone-error"
                              : undefined
                          }
                          onChange={(e) =>
                            handleChange("phone", e.target.value)
                          }
                          style={{ flex: 1 }}
                        />
                      </div>
                    </>
                  )}
                  {createFieldErrors.phone && (
                    <div
                      id="create-lead-phone-error"
                      role="alert"
                      style={{
                        color: "#b42318",
                        fontSize: "0.8rem",
                        marginTop: "0.35rem",
                      }}
                    >
                      {createFieldErrors.phone}
                    </div>
                  )}
                </div>
              )}
              {(!isGeneric || createLeadVisibleFieldSet.has("source")) && (
                <div>
                  <label
                    htmlFor="create-lead-source"
                    style={createLeadFieldLabelStyle}
                  >
                    Lead Source
                    {isGeneric && createLeadRequiredFieldSet.has("source") && (
                      <span
                        aria-hidden="true"
                        className="required-mark"
                        style={requiredMarkStyle}
                      >
                        *
                      </span>
                    )}
                  </label>
                  <select
                    id="create-lead-source"
                    className="input-field"
                    name="source"
                    required={
                      isGeneric && createLeadRequiredFieldSet.has("source")
                    }
                    value={newLead.source}
                    onChange={(e) => handleChange("source", e.target.value)}
                  >
                    {isWellness
                      ? WELLNESS_SOURCE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))
                      : isTravel
                        ? TRAVEL_SOURCE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))
                        : SOURCE_OPTIONS.map((src) => (
                            <option key={src} value={src}>
                              {src}
                            </option>
                          ))}
                  </select>
                </div>
              )}

              {isGeneric && createLeadAdditionalSystemFields.map((field) => {
                const required = createLeadRequiredFieldSet.has(field.key);
                const inputId = `create-lead-${field.key}`;
                const commonProps = {
                  id: inputId,
                  name: field.key,
                  className: "input-field",
                  required,
                  value: newLead[field.key] || "",
                  onChange: (event) => handleChange(field.key, event.target.value),
                };
                return (
                  <div key={field.key}>
                    <label htmlFor={inputId} style={createLeadFieldLabelStyle}>
                      {field.label}
                      {required && (
                        <span aria-hidden="true" className="required-mark" style={requiredMarkStyle}>
                          *
                        </span>
                      )}
                    </label>
                    {field.inputType === "textarea" ? (
                      <textarea
                        {...commonProps}
                        rows={3}
                        maxLength={2000}
                        placeholder={field.label}
                      />
                    ) : (
                      <input
                        {...commonProps}
                        type={field.inputType || "text"}
                        maxLength={field.maxLength || 191}
                        placeholder={field.label}
                      />
                    )}
                  </div>
                );
              })}

              {/* #600  wellness extras: treatment of interest (dropdown of
                    catalog services + a free-text "Other" fallback if the
                    catalogue is empty), preferred clinic, preferred
                    practitioner. All three persist on Contact and feed
                    marketing-attribution + lead-routing downstream. */}
              {isWellness && (
                <>
                  {services.length > 0 ? (
                    <select
                      className="input-field"
                      name="treatmentOfInterest"
                      value={newLead.treatmentOfInterest}
                      onChange={(e) =>
                        handleChange("treatmentOfInterest", e.target.value)
                      }
                    >
                      <option value="">Treatment of interest (optional)</option>
                      {services.map((svc) => (
                        <option key={svc.id} value={svc.name || svc.title}>
                          {svc.name || svc.title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      name="treatmentOfInterest"
                      placeholder="Treatment of interest (optional)"
                      maxLength={191}
                      className="input-field"
                      value={newLead.treatmentOfInterest}
                      onChange={(e) =>
                        handleChange("treatmentOfInterest", e.target.value)
                      }
                    />
                  )}
                  {locations.length > 0 && (
                    <select
                      className="input-field"
                      name="preferredLocationId"
                      value={newLead.preferredLocationId}
                      onChange={(e) =>
                        handleChange("preferredLocationId", e.target.value)
                      }
                    >
                      <option value="">Preferred clinic (optional)</option>
                      {locations.map((loc) => (
                        <option key={loc.id} value={loc.id}>
                          {loc.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {staff.filter(
                    (s) => (s.wellnessRole || "").toLowerCase() === "doctor",
                  ).length > 0 && (
                    <select
                      className="input-field"
                      name="preferredPractitionerId"
                      value={newLead.preferredPractitionerId}
                      onChange={(e) =>
                        handleChange("preferredPractitionerId", e.target.value)
                      }
                    >
                      <option value="">
                        Preferred practitioner (optional)
                      </option>
                      {staff
                        .filter(
                          (s) =>
                            (s.wellnessRole || "").toLowerCase() === "doctor",
                        )
                        .map((doc) => (
                          <option key={doc.id} value={doc.id}>
                            {doc.name || doc.email}
                          </option>
                        ))}
                    </select>
                  )}
                </>
              )}

              {renderCustomFieldInputs(
                newLead.customFields,
                handleCustomFieldChangeNew,
                isGeneric ? createLeadVisibleFieldSet : null,
                isGeneric ? createLeadRequiredFieldSet : null,
              )}
              </div>

              <div
                className={isGeneric ? "create-lead-form__actions" : undefined}
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "0.5rem",
                  marginTop: "0.5rem",
                }}
              >
                {isGeneric && (
                  <button type="button" className="btn-secondary" onClick={clearCreateLeadDraft}>
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  className={isGeneric ? "create-lead-cancel" : undefined}
                  onClick={closeCreate}
                  style={{
                    padding: "0.5rem 1rem",
                    borderRadius: 6,
                    border: "1px solid var(--border-color)",
                    background: "var(--surface-color)",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                    fontSize: "0.875rem",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ padding: "0.5rem 1rem", fontSize: "0.875rem" }}
                >
                  Add Lead
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      {leadDuplicate && (
        <DuplicateContactModal
          existingContactId={leadDuplicate.existingContactId}
          matchedBy={leadDuplicate.matchedBy}
          contact={leadDuplicate.contact}
          allowCreateAnyway={
            !(isGeneric && leadDuplicate.matchedBy === "email")
          }
          creating={creatingDuplicateLead}
          createAnywayLabel="Create separate product lead"
          creatingLabel="Creating separate lead…"
          onEditDetails={() => setLeadDuplicate(null)}
          onCreateAnyway={createSeparateProductLead}
        />
      )}

      {editing && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditing(null);
          }}
          style={{
            position: "fixed",
            inset: 0,
            background: "var(--catalogue-modal-backdrop)",
            backdropFilter: "blur(4px)",
            WebkitBackdropFilter: "blur(4px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
            padding: "1rem",
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Edit Lead"
        >
          <div
            className={`card${isGeneric ? " generic-lead-edit-modal" : ""}`}
            style={{
              background: "var(--bg-color)",
              color: "var(--text-primary)",
              width: "100%",
              maxWidth: 480,
              maxHeight: "90vh",
              ...(isGeneric
                ? {
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                  }
                : { overflowY: "auto" }),
              padding: "1.5rem",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: "1rem",
                ...(isGeneric ? { flexShrink: 0 } : {}),
              }}
            >
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 600 }}>
                Edit Lead
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close"
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  padding: 4,
                }}
              >
                <X size={18} />
              </button>
            </div>
            <form
              onSubmit={submitEdit}
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "0.875rem",
                ...(isGeneric
                  ? {
                      minHeight: 0,
                      overflow: "hidden",
                    }
                  : {}),
              }}
            >
              <div
                data-testid={isGeneric ? "generic-edit-fields-scroll" : undefined}
                style={isGeneric
                  ? {
                      display: "flex",
                      flex: "1 1 auto",
                      flexDirection: "column",
                      gap: "0.875rem",
                      minHeight: 0,
                      overflowY: "auto",
                      overflowX: "hidden",
                      paddingRight: "0.25rem",
                      scrollbarGutter: "stable",
                    }
                  : { display: "contents" }}
              >
              {isGeneric && genericRowEditFields
                .filter((field) => field.type !== "custom")
                .map((field) => {
                  const inputId = `generic-row-edit-${field.formKey || field.key}`;
                  const formKey = field.formKey || field.key;
                  const setValue = (value) => {
                    setEditForm((previous) => {
                      const next = { ...previous, [formKey]: value };
                      if (formKey === "name") {
                        const parts = splitLeadName(value);
                        next.firstName = parts.firstName;
                        next.lastName = parts.lastName;
                      }
                      if (formKey === "firstName" || formKey === "lastName") {
                        next.name = [
                          formKey === "firstName" ? value : previous.firstName,
                          formKey === "lastName" ? value : previous.lastName,
                        ].filter(Boolean).join(" ");
                      }
                      return next;
                    });
                    if (editFieldErrors[formKey]) {
                      const nextError = getGenericEditFieldError(formKey, value);
                      if (!nextError) {
                        setEditFieldErrors((previous) => ({ ...previous, [formKey]: "" }));
                      }
                    }
                  };
                  let control;
                  if (field.type === "status") {
                    const statusValue = genericLeadStatuses.value(editForm[formKey]);
                    control = (
                      <select id={inputId} className="input-field" value={statusValue} onChange={(event) => setValue(event.target.value)}>
                        {editForm[formKey] && !genericLeadStatuses.options.some((option) => option.value === statusValue) && <option value={statusValue} disabled>{genericLeadStatuses.label(editForm[formKey])} (current)</option>}
                        {genericLeadStatuses.options.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    );
                  } else if (field.type === "assignee") {
                    control = (
                      <select id={inputId} className="input-field" value={editForm.assignedToId} onChange={(event) => setValue(event.target.value)}>
                        <option value="">Unassigned</option>
                        {assignableStaff(editing).map((staffMember) => (
                          <option key={staffMember.id} value={staffMember.id}>{staffOptionLabel(staffMember)}</option>
                        ))}
                      </select>
                    );
                  } else if (field.type === "campaign") {
                    control = (
                      <select id={inputId} className="input-field" value={editForm.callifiedCampaignId} onChange={(event) => setValue(event.target.value)}>
                        <option value="">Unassigned</option>
                        {callifiedCampaigns.map((campaign) => (
                          <option key={campaign.id} value={campaign.id}>{campaign.name || `Campaign ${campaign.id}`}</option>
                        ))}
                      </select>
                    );
                  } else if (field.type === "callStatus") {
                    control = (
                      <select id={inputId} className="input-field" value={editForm.callifiedLeadStatus} onChange={(event) => setValue(event.target.value)}>
                        {CALL_STATUS_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    );
                  } else if (field.type === "textarea") {
                    control = <textarea id={inputId} className="input-field" rows={3} value={editForm[formKey]} onChange={(event) => setValue(event.target.value)} />;
                  } else {
                    control = (
                      <input
                        id={inputId}
                        type={field.type === "tags" ? "text" : field.type}
                        className="input-field"
                        value={editForm[formKey] ?? ""}
                        aria-invalid={Boolean(editFieldErrors[formKey])}
                        aria-describedby={editFieldErrors[formKey] ? `${inputId}-error` : undefined}
                        onChange={(event) => setValue(
                          formKey === "name"
                            ? sanitizeLeadNameInput(event.target.value)
                            : event.target.value,
                        )}
                        onBlur={() => {
                          const error = getGenericEditFieldError(formKey, editForm[formKey]);
                          setEditFieldErrors((previous) => ({ ...previous, [formKey]: error }));
                        }}
                        required={formKey === "name"}
                      />
                    );
                  }
                  return (
                    <div key={field.key}>
                      <label htmlFor={inputId} style={createLeadFieldLabelStyle}>{field.label}</label>
                      {control}
                      {editFieldErrors[formKey] && (
                        <div
                          id={`${inputId}-error`}
                          role="alert"
                          style={{
                            color: "#b42318",
                            fontSize: "0.8rem",
                            marginTop: "0.35rem",
                          }}
                        >
                          {editFieldErrors[formKey]}
                        </div>
                      )}
                    </div>
                  );
                })}
              {isGeneric && genericRowEditCustomKeys.size > 0 && renderCustomFieldInputs(
                editForm.customFields,
                handleCustomFieldChangeEdit,
                genericRowEditCustomKeys,
              )}
              {!isGeneric && (
                <>
              <input
                type="text"
                placeholder="Full Name"
                required
                className="input-field"
                value={editForm.name}
                onChange={(e) =>
                  setEditForm((prev) => ({
                    ...prev,
                    name: isGeneric
                      ? sanitizeLeadNameInput(e.target.value)
                      : e.target.value,
                  }))
                }
              />
              <input
                type="email"
                placeholder="Email Address"
                className="input-field"
                value={editForm.email}
                onChange={(e) =>
                  setEditForm((prev) => ({ ...prev, email: e.target.value }))
                }
              />
              <input
                type="text"
                placeholder="Company"
                className="input-field"
                value={editForm.company}
                onChange={(e) =>
                  setEditForm((prev) => ({ ...prev, company: e.target.value }))
                }
              />
              <input
                type="text"
                placeholder="Job Title"
                className="input-field"
                value={editForm.title}
                onChange={(e) =>
                  setEditForm((prev) => ({ ...prev, title: e.target.value }))
                }
              />
              <select
                className="input-field"
                value={editForm.source}
                onChange={(e) =>
                  setEditForm((prev) => ({ ...prev, source: e.target.value }))
                }
              >
                {isWellness
                  ? WELLNESS_SOURCE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))
                  : isTravel
                    ? TRAVEL_SOURCE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))
                    : SOURCE_OPTIONS.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
              </select>
              {renderCustomFieldInputs(
                editForm.customFields,
                handleCustomFieldChangeEdit,
              )}
                </>
              )}
              </div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: "0.5rem",
                  marginTop: "0.5rem",
                  ...(isGeneric
                    ? {
                        flexShrink: 0,
                        paddingTop: "0.75rem",
                        borderTop: "1px solid var(--border-color)",
                        background: "var(--bg-color)",
                      }
                    : {}),
                }}
              >
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  style={{
                    padding: "0.5rem 1rem",
                    borderRadius: 6,
                    border: "1px solid var(--border-color)",
                    background: "var(--surface-color)",
                    color: "var(--text-secondary)",
                    cursor: "pointer",
                    fontSize: "0.875rem",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={editSaving}
                  style={{ padding: "0.5rem 1rem", fontSize: "0.875rem" }}
                >
                  {editSaving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {isGeneric && callifiedCallLead && (
        <CallifiedLeadCallDialog
          lead={callifiedCallLead}
          defaultCampaignId={
            callifiedCallLead.callifiedCampaignId
              ? String(callifiedCallLead.callifiedCampaignId)
              : ""
          }
          onClose={() => setCallifiedCallLead(null)}
          onCalled={fetchLeads}
        />
      )}

      {isGeneric && creating && createLeadFieldsPickerOpen && (
        <CreateLeadFieldsPicker
          fields={createLeadFieldCatalog}
          visibleKeys={createLeadVisibleFieldKeys}
          requiredKeys={createLeadRequiredFieldKeys}
          onClose={() => setCreateLeadFieldsPickerOpen(false)}
          onSave={saveCreateLeadFieldPrefs}
        />
      )}

      {leadFieldModalOpen && supportsLeadCustomFields && isAdmin && (
        <LeadFieldCreateModal
          notify={notify}
          existingFields={customFieldDefs}
          reservedFields={[
            ...BUILTIN_RULE_COLUMNS,
            ...leadColumnCatalog.filter((field) => !String(field.key || "").startsWith("cf_")),
          ]}
          onClose={() => setLeadFieldModalOpen(false)}
          onCreated={handleLeadFieldCreated}
        />
      )}

      {isGeneric && callifiedDetailsLead && (
        <CallifiedCallDetailsDrawer
          lead={callifiedDetailsLead}
          onClose={() => setCallifiedDetailsLead(null)}
        />
      )}

      {isGeneric && callStatusDrawerOpen && (
        <CallifiedCallStatusDrawer campaigns={callifiedCampaigns}
          initialConfirm={confirmDrawerStop}
          onManage={canManageCallSettings ? () => { setConfirmDrawerStop(false); setCallStatusDrawerOpen(false); setAutomationSection('retries'); setAiSettingsOpen(true); } : undefined}
          onQueueChanged={() => setDialRunsVersion(version => version + 1)}
          connected={callifiedConfigured}
          canWrite={canLeadWrite}
          canDelete={canLeadDelete}
          canManage={['ADMIN', 'MANAGER'].includes(auth?.user?.role)}
          onClose={() => { setConfirmDrawerStop(false); setCallStatusDrawerOpen(false); }}
        />
      )}

      {bulkDeleting && (
        <div
          role="status"
          aria-live="polite"
          aria-label="Deleting selected leads"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 2000,
            display: "grid",
            placeItems: "center",
            background: "rgba(15, 23, 42, 0.58)",
            backdropFilter: "blur(2px)",
          }}
        >
          <div
            className="leads-bulk-delete-progress"
            style={{
              minWidth: "min(320px, calc(100vw - 2rem))",
              padding: "1.5rem 1.75rem",
              borderRadius: 14,
              boxShadow: "0 18px 48px rgba(0, 0, 0, 0.28)",
              textAlign: "center",
              userSelect: "none",
            }}
          >
            <RefreshCw
              size={32}
              aria-hidden="true"
              style={{ color: "var(--accent-color)", animation: "spin 0.9s linear infinite", marginBottom: 12 }}
            />
            <strong style={{ display: "block", fontSize: "1rem", color: "var(--text-primary)" }}>
              Deleting selected leads…
            </strong>
            <span style={{ display: "block", marginTop: 6, fontSize: "0.85rem", color: "var(--text-secondary)" }}>
              Removing {selectedLeads.length} lead{selectedLeads.length === 1 ? "" : "s"} and related data. Please wait.
            </span>
          </div>
        </div>
      )}

      {isGeneric && duplicateGroups && (
        <div className="leads-group-selection-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !duplicateActionBusy) setDuplicateGroups(null);
        }}>
          <div className="leads-group-selection-dialog" role="dialog" aria-modal="true" aria-labelledby="leads-duplicate-actions-title">
            <h2 id="leads-duplicate-actions-title">Manage all duplicate leads</h2>
            <p>{duplicateGroups.length} duplicate group{duplicateGroups.length === 1 ? "" : "s"} with {duplicateGroups.reduce((sum, lead) => sum + lead.emailGroupChildren.length, 0)} extra lead{duplicateGroups.reduce((sum, lead) => sum + lead.emailGroupChildren.length, 0) === 1 ? "" : "s"}. One parent lead in each group will be kept.</p>
            <div className="leads-group-selection-actions">
              {canLeadUpdate && <button type="button" className="btn-secondary" disabled={duplicateActionBusy || duplicateGroups.length === 0} onClick={() => handleDuplicateGroupAction("merge")}>Merge duplicates</button>}
              {canLeadDelete && <button type="button" className="btn-danger" disabled={duplicateActionBusy || duplicateGroups.length === 0} onClick={() => handleDuplicateGroupAction("delete")}>Delete duplicates</button>}
              <button type="button" className="btn-secondary" disabled={duplicateActionBusy} onClick={() => setDuplicateGroups(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {isGeneric && groupDeleteLead && (
        <div className="leads-group-selection-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setGroupDeleteLead(null);
        }}>
          <div className="leads-group-selection-dialog" role="dialog" aria-modal="true" aria-labelledby="leads-group-delete-title">
            <h2 id="leads-group-delete-title">Delete leads with this email</h2>
            <p>{groupDeleteLead.email} has {groupDeleteLead.emailGroupChildren.length + 1} leads. Delete all of them, or choose the leads yourself.</p>
            <div className="leads-group-selection-actions">
              <button type="button" className="btn-secondary" onClick={() => setGroupDeleteLead(null)}>Cancel</button>
              <button type="button" className="btn-secondary" onClick={() => {
                setExpandedEmailGroups((current) => new Set([...current, groupDeleteLead.id]));
                markEmailGroupSeen(groupDeleteLead);
                setGroupDeleteLead(null);
              }}>Choose myself</button>
              <button type="button" className="btn-danger" onClick={async () => {
                const ids = [groupDeleteLead.id, ...groupDeleteLead.emailGroupChildren.map((member) => member.id)];
                setGroupDeleteLead(null);
                const ok = await notify.confirm({ title: 'Delete all leads with this email?',
                  message: `Delete ${ids.length} leads? They will move to Lead Trash.`,
                  confirmText: 'Delete all', cancelText: 'Cancel', destructive: true });
                if (!ok) return;
                try {
                  const result = await runLeadBatches('/api/contacts/bulk-delete', 'DELETE', ids, {}, setBulkProgress);
                  notify.success(`Deleted ${result.deleted} lead${result.deleted === 1 ? '' : 's'}`);
                  setSelectedLeads((current) => current.filter((id) => !ids.includes(id)));
                  fetchLeads({ background: true });
                } catch (error) { notify.error(error.message || 'Failed to delete leads'); }
                finally { setBulkProgress(null); }
              }}>Delete all {groupDeleteLead.emailGroupChildren.length + 1} leads</button>
            </div>
          </div>
        </div>
      )}
      {isGeneric && groupSelectionLead && (
        <div className="leads-group-selection-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setGroupSelectionLead(null);
        }}>
          <div className="leads-group-selection-dialog" role="dialog" aria-modal="true" aria-labelledby="leads-group-selection-title">
            <h2 id="leads-group-selection-title">Select leads with this email</h2>
            <p>{groupSelectionLead.email} has {groupSelectionLead.emailGroupChildren.length + 1} leads. Select all of them, or choose the leads yourself.</p>
            <div className="leads-group-selection-actions">
              <button type="button" className="btn-secondary" onClick={() => setGroupSelectionLead(null)}>Cancel</button>
              <button type="button" className="btn-secondary" onClick={() => {
                setExpandedEmailGroups((current) => new Set([...current, groupSelectionLead.id]));
                setManualSelectionGroups((current) => new Set([...current, groupSelectionLead.id]));
                markEmailGroupSeen(groupSelectionLead);
                setGroupSelectionLead(null);
              }}>Choose myself</button>
              <button type="button" className="btn-primary" onClick={() => {
                const ids = [groupSelectionLead.id, ...groupSelectionLead.emailGroupChildren.map((member) => member.id)];
                setSelectedLeads((current) => Array.from(new Set([...current, ...ids])));
                setGroupSelectionLead(null);
              }}>All {groupSelectionLead.emailGroupChildren.length + 1} leads</button>
            </div>
          </div>
        </div>
      )}

      <GenericLeadsAssistant
        isGeneric={isGeneric}
        selectedLeadId={selectedLeads.length === 1 ? selectedLeads[0] : null}
        activeFilters={{
          search: searchTerm,
          nameStartsWith,
          source: sourceFilter,
          campaign: campaignFilter,
          callStatus: leadStatusFilter,
          assignee: assigneeFilter,
          scoreMin,
          scoreMax,
          advancedFilters,
        }}
        onApplyFilters={isGeneric ? applyAssistantFilters : undefined}
        onRefresh={() => fetchLeads({ background: true })}
        positionStorageKey={`generic-leads-assistant-position.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`}
        sessionStorageKey={`generic-leads-assistant-session.${auth?.tenant?.id || "tenant"}.${auth?.user?.userId || auth?.user?.id || "user"}`}
      />
    </div>
  );
};

const actionIconBtn = {
  background: "transparent",
  border: "none",
  cursor: "pointer",
  padding: 4,
  color: "var(--text-secondary)",
  display: "inline-flex",
  alignItems: "center",
};

export default Leads;
