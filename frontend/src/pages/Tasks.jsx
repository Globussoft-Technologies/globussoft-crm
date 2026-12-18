import React, { useState, useEffect, useContext, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { fetchApi } from '../utils/api';
import { DashboardBackLink } from '../components/PageHeader';
import { useNotify } from '../utils/notify';
import { AuthContext } from '../App';
import { usePermissions } from '../hooks/usePermissions';
import { accessibleSubBrands, subBrandShortLabel } from '../utils/travelSubBrand';
import { useActiveSubBrand } from '../utils/subBrand';
import { CheckCircle2, Phone, Calendar, Search, Plus, AlertTriangle, Clock, Flame, X, ChevronDown, Eye, Edit3, Trash2, Save, UserRound, Mail, MessageCircle, RefreshCw, History, Settings2 } from 'lucide-react';
import TagPickerPopover from './wellness/patients/TagPickerPopover';
import { tagChipStyle, chipRemoveStyle, modalInputStyle, filterLabelStyle } from './wellness/patients/styles';
import { tagColour } from './wellness/patients/constants';
import PageHeaderInfo from '../components/PageHeaderInfo';
import CompactStatChip from '../components/CompactStatChip';

const PRIORITY_CONFIG = {
  Critical: { color: '#ef4444', bg: 'rgba(239,68,68,0.08)', border: '#ef4444', pulse: true },
  High:     { color: '#f97316', bg: 'rgba(249,115,22,0.08)', border: '#f97316', pulse: false },
  Medium:   { color: '#3b82f6', bg: 'rgba(59,130,246,0.08)', border: '#3b82f6', pulse: false },
  Low:      { color: '#64748b', bg: 'rgba(100,116,139,0.08)', border: '#475569', pulse: false },
};

// #296: backend (or a stale workflow) can hand us values like CRITICAL_OMG
// that aren't in the canonical enum. Map known cases case-insensitively, then
// fall back to "Other" so the UI never shows a screaming all-caps badge.
const PRIORITY_LABELS = { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical' };

function normalizePriority(raw) {
  if (!raw) return 'Medium';
  const upper = String(raw).toUpperCase();
  if (PRIORITY_LABELS[upper]) return PRIORITY_LABELS[upper];
  // Common backend variant, e.g. 'CRITICAL_OMG' → "Critical"
  for (const key of Object.keys(PRIORITY_LABELS)) {
    if (upper.startsWith(key)) return PRIORITY_LABELS[key];
  }
  return 'Other';
}

function PriorityBadge({ priority }) {
  const normalized = normalizePriority(priority);
  const cfg = PRIORITY_CONFIG[normalized] || PRIORITY_CONFIG.Medium;
  return (
    <span style={{
      padding: '0.2rem 0.6rem', borderRadius: '999px', fontSize: '0.7rem',
      fontWeight: 'bold', backgroundColor: cfg.bg, color: cfg.color,
      border: `1px solid ${cfg.color}33`,
    }}>
      {normalized === 'Critical' && '🔴 '}
      {normalized === 'High' && '🟠 '}
      {normalized === 'Medium' && '🔵 '}
      {normalized === 'Low' && '⚪ '}
      {normalized}
    </span>
  );
}

function isOpenStatus(status) {
  return !['Completed', 'Cancelled'].includes(String(status || 'Pending'));
}

function isOverdue(task) {
  return task.dueDate && isOpenStatus(task.status) && new Date(task.dueDate) < new Date();
}

// #608: warn when the user is creating a task with a due date that is already
// in the past. We don't block — some workflows legitimately back-fill a task
// to record it after the fact — but the form should make it loud so the user
// doesn't accidentally inflate the Overdue counter on the dashboard.
function isPastDate(localDateTimeStr) {
  if (!localDateTimeStr) return false;
  const picked = new Date(localDateTimeStr);
  if (Number.isNaN(picked.getTime())) return false;
  return picked.getTime() < Date.now();
}

function formatDateTimeLocal(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatCompletedTimestamp(value) {
  if (!value) return 'Completion time unavailable';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Completion time unavailable';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function taskLeadLabel(task) {
  return task.contact?.name || task.contact?.email || (task.contactId ? `Lead #${task.contactId}` : 'Lead unavailable');
}

// Tags + description are encoded together in the Task.notes field so the
// schema needs no migration. Format: JSON prefix sentinel + envelope.
// Falls back gracefully for old plain-text notes.
const NOTES_TAG = '__task_meta__';
function encodeNotes(tagIds, description, resolutionNote = '') {
  if ((!tagIds || tagIds.length === 0) && !resolutionNote) return description || null;
  return `${NOTES_TAG}${JSON.stringify({ t: tagIds || [], d: description || '', r: resolutionNote || '' })}`;
}
function decodeNotes(raw) {
  if (!raw) return { tagIds: [], description: '', resolutionNote: '' };
  if (!raw.startsWith(NOTES_TAG)) return { tagIds: [], description: raw, resolutionNote: '' };
  try {
    const { t, d, r } = JSON.parse(raw.slice(NOTES_TAG.length));
    return { tagIds: Array.isArray(t) ? t : [], description: d || '', resolutionNote: r || '' };
  } catch {
    return { tagIds: [], description: raw, resolutionNote: '' };
  }
}

function parseExtensionTaskDescription(description) {
  const text = String(description || '').trim();
  const match = text.match(/^(.*?)\s*\|\s*Key:\s*(.*?)\s*\|\s*Stage:\s*(.*?)\s*$/s);
  if (!match) return null;
  return { summary: match[1].trim(), followUp: match[2].trim() };
}

// Activity kind + visit result. Both are optional — leaving Type blank keeps
// the pre-existing "plain task" behaviour. "Meeting" / "Site Visit" are what
// the Lead Reports meetings-and-visits and visited-but-not-booked reports read
// (see backend/lib/leadReportMetrics.js).
const TASK_TYPES = ['Task', 'Call', 'Follow Up', 'Meeting', 'Site Visit'];
// Allowlist for the `?type=` deep-link param — an unrecognised value falls
// back to a blank type rather than putting an unsaveable string in the form
// (the backend rejects anything outside ALLOWED_TASK_TYPES with a 400).
const ALLOWED_DEEPLINK_TYPES = TASK_TYPES;
const TASK_OUTCOMES = [
  { value: '', label: 'No outcome yet' },
  { value: 'booked', label: 'Booked' },
  { value: 'interested', label: 'Interested' },
  { value: 'not_interested', label: 'Not interested' },
  { value: 'reschedule', label: 'Reschedule' },
  { value: 'no_show', label: 'No show' },
];
const VISIT_TYPES = ['Meeting', 'Site Visit'];
const TASK_ASSIGNMENT_RULES_KEY = 'generic.taskAssignmentRules';
const emptyTaskRuleDraft = () => ({
  id: `task-rule-${Date.now()}`,
  name: '', mappings: [{ assignerRole: 'ADMIN', assigneeRole: 'MANAGER' }], isActive: true, isDefault: false,
});

const normalizeTaskAssignmentRules = (rules, preferredRuleId = null) => {
  if (!Array.isArray(rules) || rules.length === 0) return [];
  const selectedId = preferredRuleId
    || rules.find((rule) => rule?.isActive === true)?.id
    || rules.find((rule) => rule?.isDefault === true)?.id
    || rules[0]?.id;
  return rules.map((rule) => ({
    ...rule,
    isActive: rule.id === selectedId,
    isDefault: rule.id === selectedId,
  }));
};

// Queue filters. All client-side: GET /api/tasks already returns the tenant's
// queue in one payload, so filtering here is instant and costs no round-trip.
const EMPTY_FILTERS = {
  q: '',
  priority: '',
  type: '',
  assignee: '',
  assignment: '',
  due: '',
  overdueOnly: false,
};

const DUE_FILTERS = [
  { value: '', label: 'Any due date' },
  { value: 'today', label: 'Due today' },
  { value: 'week', label: 'Due in 7 days' },
  { value: 'nodate', label: 'No due date' },
];

const EMPTY_FORM = {
  title: '',
  status: 'Pending',
  priority: 'Medium',
  type: '',
  sourceDiagnosticId: '',
  outcome: '',
  dueDate: '',
  completedAt: '',
  assignedToId: '',
  contactId: '',
  tagIds: [],
  description: '',
  resolutionNote: '',
};

const TRAVEL_STATUS_OPTIONS = ['Pending', 'In Process', 'Completed'];
const DEFAULT_STATUS_OPTIONS = ['Pending', 'In Progress', 'Completed', 'Cancelled'];

export default function Tasks() {
  const notify = useNotify();
  const navigate = useNavigate();
  const { hasPermission, isReady: permsReady } = usePermissions();
  const [tasks, setTasks] = useState([]);
  const [selectedStat, setSelectedStat] = useState('all');
  const [activePage, setActivePage] = useState(1);
  const [completedPage, setCompletedPage] = useState(1);
  const [activeTotal, setActiveTotal] = useState(0);
  const [completedTotal, setCompletedTotal] = useState(0);
  const TASKS_PAGE_SIZE = 8;
  const [staff, setStaff] = useState([]);
  const [tenantRoles, setTenantRoles] = useState([]);
  const [taskContacts, setTaskContacts] = useState([]);
  const [showContactPicker, setShowContactPicker] = useState(false);
  const [taskContactSearch, setTaskContactSearch] = useState('');
  const [allTags, setAllTags] = useState([]);
  const [newTask, setNewTask] = useState(EMPTY_FORM);
  const [taskNameError, setTaskNameError] = useState('');
  const [taskContext, setTaskContext] = useState(null);
  const travelTaskReturnToRef = useRef('');
  const [showTagPicker, setShowTagPicker] = useState(false);
  const tagAnchorRef = useRef(null);

  // Travel vertical only: the "Assign to" dropdown lists STAFF (agents), scoped
  // to the active sub-brand so e.g. an RFU-only operator isn't offered TMC
  // agents. Generic / wellness tenants don't render the staff dropdown at all,
  // so their Tasks form is unchanged.
  const { tenant, user } = useContext(AuthContext) || {};
  const isTravel = tenant?.vertical === 'travel';
  const isWellness = tenant?.vertical === 'wellness';
  const isGeneric = !isTravel && !isWellness;
  const role = String(user?.role || '').toUpperCase();
  const currentUserId = user?.userId || user?.id || null;
  const taskDraftKey = isGeneric && tenant?.id && currentUserId
    ? `generic-task-draft:${tenant.id}:${currentUserId}` : null;
  const ruleDraftKey = isGeneric && tenant?.id && currentUserId
    ? `generic-task-rules-draft:${tenant.id}:${currentUserId}` : null;
  const roleFallbackCanManage = !isWellness && ['ADMIN', 'MANAGER', 'OWNER'].includes(role);
  const canAssignGenericTasks = isGeneric && ['ADMIN', 'MANAGER'].includes(role);
  const canCreateGenericTaskForSelf = isGeneric && role === 'USER';
  const canCreateTasks = isWellness
    ? permsReady && hasPermission('tasks', 'write')
    : roleFallbackCanManage || !permsReady || hasPermission('tasks', 'write');
  const canUpdateTasks = isWellness
    ? permsReady && hasPermission('tasks', 'update')
    : roleFallbackCanManage || !permsReady || hasPermission('tasks', 'update') || hasPermission('tasks', 'write');
  const canDeleteTasks = isWellness
    ? permsReady && hasPermission('tasks', 'delete')
    : roleFallbackCanManage || (permsReady && hasPermission('tasks', 'delete'));
  const { activeSubBrand } = useActiveSubBrand();
  const genericAssignableStaff = staff.filter((s) =>
    String(s.role || '').toUpperCase() !== 'ADMIN'
    && String(s.role || '').toUpperCase() !== 'CUSTOMER'
    && !s.deactivatedAt
    && (!s.userType || s.userType === 'STAFF')
    && !(role === 'ADMIN' && String(s.id) === String(currentUserId))
    && !(role === 'USER' && String(s.role || '').toUpperCase() !== 'USER')
    && !(role === 'USER' && String(s.id) === String(currentUserId))
  );
  const assignableStaff = isGeneric
    ? genericAssignableStaff
    : !isTravel
      ? staff
      : (activeSubBrand
          ? staff.filter((s) => accessibleSubBrands(s).includes(activeSubBrand))
          : staff);
  const genericRoleOptions = Array.from(new Set(
    tenantRoles
      .filter((roleDefinition) => String(roleDefinition.userType || 'STAFF').toUpperCase() === 'STAFF')
      .map((roleDefinition) => String(roleDefinition.key || '').toUpperCase())
      .filter(Boolean)
      .concat(staff
        .filter((member) => !member.deactivatedAt && String(member.userType || 'STAFF').toUpperCase() === 'STAFF' && String(member.role || '').toUpperCase() !== 'CUSTOMER')
        .map((member) => String(member.primaryRole?.key || member.role || '').toUpperCase())
        .filter(Boolean))
      .concat(['ADMIN', 'MANAGER', 'USER'])
  )).sort();
  const genericRoleLabels = Object.fromEntries([
    ...tenantRoles.map((roleDefinition) => [String(roleDefinition.key || '').toUpperCase(), roleDefinition.name || roleDefinition.key]),
    ...staff.map((member) => [String(member.primaryRole?.key || member.role || '').toUpperCase(), member.primaryRole?.name || member.role]),
  ].filter(([key]) => key));
  const genericRoleLabel = (roleKey) => genericRoleLabels[roleKey] || roleKey;
  const genericTargetRoleOptions = genericRoleOptions.filter((option) => option !== 'ADMIN');
  const genericDefaultAssignmentRules = [
    { name: 'Default role assignments', mappings: [{ assignerRole: 'ADMIN', assigneeRole: 'MANAGER' }, { assignerRole: 'ADMIN', assigneeRole: 'USER' }, { assignerRole: 'MANAGER', assigneeRole: 'USER' }, { assignerRole: 'USER', assigneeRole: 'USER' }] },
  ];
  // #893: the Enqueue Activity form used to sit inline above the queue,
  // eating vertical real-estate and inviting accidental typing. Mirror the
  // c031ba0 pattern: header "+ Create Task" CTA opens this drawer; close on
  // X / ESC / outside-click; submit handler is preserved verbatim.
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (!creating || !taskDraftKey) return;
    try {
      if (JSON.stringify(newTask) !== JSON.stringify(EMPTY_FORM)) {
        localStorage.setItem(taskDraftKey, JSON.stringify(newTask));
      }
    } catch { /* Storage may be unavailable; the form still works. */ }
  }, [creating, newTask, taskDraftKey]);
  const [selectedTask, setSelectedTask] = useState(null);
  const [editingTask, setEditingTask] = useState(false);
  const [editTask, setEditTask] = useState(EMPTY_FORM);
  const [notificationReadiness, setNotificationReadiness] = useState(null);
  const [lastAssignmentNotice, setLastAssignmentNotice] = useState(null);
  const [showTaskHistory, setShowTaskHistory] = useState(false);
  const [showTaskRules, setShowTaskRules] = useState(false);
  const [taskRules, setTaskRules] = useState([]);
  const [taskRuleDraft, setTaskRuleDraft] = useState(emptyTaskRuleDraft);
  const [taskRuleNameTouched, setTaskRuleNameTouched] = useState(false);
  const taskRuleNameError = taskRuleDraft.name.trim().length > 50
    ? 'Rule name must be 50 characters or fewer.'
    : taskRuleDraft.name.trim() && !/\p{L}/u.test(taskRuleDraft.name)
      ? 'Rule name cannot contain only numbers or symbols. Include at least one letter.'
      : '';
  const savedTaskRulesRef = useRef([]);
  useEffect(() => {
    if (!showTaskRules || !ruleDraftKey) return;
    try {
      const hasDraft = taskRuleDraft.name || JSON.stringify(taskRules) !== JSON.stringify(savedTaskRulesRef.current)
        || taskRuleDraft.mappings.length !== 1
        || taskRuleDraft.mappings[0]?.assignerRole !== 'ADMIN'
        || taskRuleDraft.mappings[0]?.assigneeRole !== 'MANAGER';
      if (hasDraft) localStorage.setItem(ruleDraftKey, JSON.stringify({ taskRuleDraft, taskRules }));
    } catch { /* Storage may be unavailable. */ }
  }, [showTaskRules, ruleDraftKey, taskRuleDraft, taskRules]);
  const [taskRulesSaving, setTaskRulesSaving] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  // Pagination changes re-query both server-side lists.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadData(); }, [activePage, completedPage, searchParams]);

  // Deep link: `/tasks?create=1&type=Site%20Visit` opens the create drawer with
  // the type pre-selected. The Lead Reports "Meetings & Visits" report links
  // here — that report reads Tasks, so without an entry point it dead-ends on
  // an empty state with no way to add the thing it is reporting on.
  // The params are stripped once consumed so a refresh (or a back-nav) doesn't
  // silently re-open the drawer over whatever the user is doing.
  useEffect(() => {
    const assignee = searchParams.get('assignee') || '';
    if (assignee) setFilters((current) => ({ ...current, assignee }));
  }, [searchParams]);

  useEffect(() => {
    if (searchParams.get('create') !== '1') return;
    const requestedType = searchParams.get('type') || '';
    const requestedContactId = isTravel ? searchParams.get('contactId') || '' : '';
    const requestedDiagnosticId = isTravel ? searchParams.get('diagnosticId') || '' : '';
    const requestedContactName = isTravel ? searchParams.get('contactName') || '' : '';
    if (isTravel) travelTaskReturnToRef.current = searchParams.get('returnTo') || '';
    if (requestedContactId) {
      setTaskContext({
        contactId: requestedContactId,
        contactName: requestedContactName || `Contact #${requestedContactId}`,
        diagnosticId: requestedDiagnosticId,
      });
    }
    setNewTask((prev) => ({
      ...prev,
      type: ALLOWED_DEEPLINK_TYPES.includes(requestedType) ? requestedType : '',
      ...(requestedContactId ? { contactId: requestedContactId } : {}),
      ...(requestedDiagnosticId ? { sourceDiagnosticId: requestedDiagnosticId } : {}),
      ...(requestedDiagnosticId && !prev.title
        ? { title: `Follow up on Diagnostic #${requestedDiagnosticId}` }
        : {}),
      ...(requestedDiagnosticId && !prev.description
        ? { description: `Advisor outreach required for ${requestedContactName || `Contact #${requestedContactId}`} after Diagnostic #${requestedDiagnosticId}.` }
        : {}),
    }));
    setCreating(true);
    const next = new URLSearchParams(searchParams);
    next.delete('create');
    next.delete('type');
    if (isTravel) {
      next.delete('contactId');
      next.delete('diagnosticId');
      next.delete('contactName');
      next.delete('returnTo');
    }
    setSearchParams(next, { replace: true });
  }, [isTravel, searchParams, setSearchParams]);

  // Load tenant tags from the wellness patients/tags endpoint so the tag
  // picker in the Add Todo modal reuses the same tag set as patients.
  useEffect(() => {
    // A read-only Tasks user can view the queue without PHI access. Patient
    // tags are optional form metadata, so only request them when the user can
    // mutate tasks AND independently has Patient read access. This prevents
    // an unrelated PHI 403 toast on an otherwise authorized Task Queue page.
    if (
      !isWellness
      || !permsReady
      || (!canCreateTasks && !canUpdateTasks)
      || !hasPermission('patients', 'read')
    ) return;
    // GET /patients/tags returns { tags: [...] }
    fetchApi('/api/wellness/patients/tags', { silent: true })
      .then((d) => setAllTags(Array.isArray(d?.tags) ? d.tags : []))
      .catch(() => {});
  }, [canCreateTasks, canUpdateTasks, hasPermission, isWellness, permsReady]);

  // All task assignees are staff users. Pre-fix the generic path populated
  // this dropdown from contacts, which mixed customers into a Task.userId
  // foreign-key picker and let non-staff rows appear as assignees.
  // Travel keeps the sub-brand filter on top of this shared staff roster.
  useEffect(() => {
    fetchApi('/api/staff')
      .then((d) => setStaff(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isGeneric) return;
    fetchApi('/api/roles?limit=100', { silent: true })
      .then((d) => setTenantRoles(Array.isArray(d?.roles) ? d.roles : []))
      .catch(() => setTenantRoles([]));
  }, [isGeneric]);

  // Generic task-queue tasks can be linked to a lead/contact so the same task
  // appears in that lead's Activities timeline. Travel and wellness keep
  // their existing task creation flow unchanged.
  useEffect(() => {
    if (!isGeneric) return;
    const loadAllTaskContacts = async () => {
      try {
        const allContacts = [];
        let page = 1;
        let totalPages = 1;
        do {
          const response = await fetchApi(`/api/contacts?fields=summary&limit=500&page=${page}&sortBy=name&sortDirection=asc`);
          const pageContacts = Array.isArray(response) ? response : (Array.isArray(response?.data) ? response.data : []);
          allContacts.push(...pageContacts);
          totalPages = Number(response?.totalPages) || 1;
          page += 1;
        } while (page <= totalPages && page <= 100);
        setTaskContacts(allContacts);
      } catch {
        setTaskContacts([]);
      }
    };
    loadAllTaskContacts();
  }, [isGeneric]);

  useEffect(() => {
    if (!isTravel) return;
    fetchApi('/api/tasks/assignment-readiness')
      .then((d) => setNotificationReadiness(d || null))
      .catch(() => setNotificationReadiness({
        travel: true,
        email: { configured: false, reason: 'Could not check email setup' },
        whatsapp: { configured: false, reason: 'Could not check WhatsApp setup' },
      }));
  }, [isTravel]);

  // #893: ESC closes the drawer to match the c031ba0 Travel-page convention.
  useEffect(() => {
    if (!creating && !selectedTask) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (creating) closeCreate();
      if (selectedTask) { setSelectedTask(null); setEditingTask(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creating, selectedTask]);

  const loadData = async () => {
    try {
      const workloadParams = searchParams.get('assignee')
        ? `&assignee=${encodeURIComponent(searchParams.get('assignee'))}`
        : '';
      const brandParam = searchParams.get('subBrand')
        ? `&subBrand=${encodeURIComponent(searchParams.get('subBrand'))}`
        : '';
      const [activeResponse, completedResponse] = await Promise.all([
        fetchApi(`/api/tasks?fields=queue&section=active&page=${activePage}&limit=${TASKS_PAGE_SIZE}${workloadParams}${brandParam}`),
        fetchApi(`/api/tasks?fields=queue&section=completed&page=${completedPage}&limit=${TASKS_PAGE_SIZE}${workloadParams}${brandParam}`),
      ]);
      if (activeResponse?.tasks && completedResponse?.tasks) {
        setTasks([...activeResponse.tasks, ...completedResponse.tasks]);
        setActiveTotal(Number(activeResponse.total) || 0);
        setCompletedTotal(Number(completedResponse.total) || 0);
        return;
      }
      // Compatibility fallback for older deployments while they roll forward.
      const t = await fetchApi('/api/tasks');
      setTasks(Array.isArray(t) ? t : []);
    } catch (err) {
      console.error(err);
    }
  };

  const Pager = ({ page, total, onChange, label }) => {
    const totalPages = Math.max(1, Math.ceil(total / TASKS_PAGE_SIZE));
    if (totalPages <= 1) return null;
    return (
      <div role="navigation" aria-label={`${label} pagination`} style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginTop: 14 }}>
        <span style={{ color: 'var(--text-secondary)', fontSize: '0.78rem' }}>Page {page} of {totalPages}</span>
        <button type="button" className="btn-secondary" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
        <button type="button" className="btn-secondary" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>Next</button>
      </div>
    );
  };

  const openTaskRules = async () => {
    let savedRules = [];
    try {
      const setting = await fetchApi(`/api/tenant-settings/${encodeURIComponent(TASK_ASSIGNMENT_RULES_KEY)}`, { silent: true });
      const raw = setting?.value || setting?.defaultValue || '[]';
      const parsed = JSON.parse(raw);
      savedRules = normalizeTaskAssignmentRules(Array.isArray(parsed) ? parsed : []);
    } catch {
      savedRules = [];
    }
    savedTaskRulesRef.current = savedRules;
    let draft = null;
    if (ruleDraftKey) {
      try { draft = JSON.parse(localStorage.getItem(ruleDraftKey)); } catch { /* Ignore invalid drafts. */ }
    }
    setTaskRules(Array.isArray(draft?.taskRules) ? draft.taskRules : savedRules);
    setTaskRuleDraft(draft?.taskRuleDraft && typeof draft.taskRuleDraft === 'object'
      && Array.isArray(draft.taskRuleDraft.mappings)
      ? { ...emptyTaskRuleDraft(), ...draft.taskRuleDraft, name: String(draft.taskRuleDraft.name || '') }
      : emptyTaskRuleDraft());
    setTaskRuleNameTouched(false);
    setShowTaskRules(true);
  };

  const clearTaskRulesDraft = () => {
    if (ruleDraftKey) {
      try { localStorage.removeItem(ruleDraftKey); } catch { /* Storage may be unavailable. */ }
    }
    setTaskRules(savedTaskRulesRef.current);
    setTaskRuleDraft(emptyTaskRuleDraft());
    setTaskRuleNameTouched(false);
  };

  const saveTaskRules = async () => {
    setTaskRulesSaving(true);
    try {
      let rulesToSave = normalizeTaskAssignmentRules(taskRules);
      const hasDraftContent = Boolean(
        taskRuleDraft.name.trim()
        || taskRules.some((rule) => rule.id === taskRuleDraft.id)
        || taskRuleDraft.mappings.some((mapping) => mapping.assignerRole !== 'ADMIN' || mapping.assigneeRole !== 'MANAGER'),
      );
      if (hasDraftContent) {
        if (taskRuleNameError) {
          setTaskRuleNameTouched(true);
          return;
        }
        if (!taskRuleDraft.name.trim() || !taskRuleDraft.mappings.length || taskRuleDraft.mappings.some((mapping) => !mapping.assignerRole || !mapping.assigneeRole)) {
          setTaskRuleNameTouched(true);
          notify.error('Complete the current rule before saving.');
          setTaskRulesSaving(false);
          return;
        }
        const nextRule = { ...taskRuleDraft, name: taskRuleDraft.name.trim() };
        rulesToSave = normalizeTaskAssignmentRules(
          taskRules.some((rule) => rule.id === nextRule.id)
            ? taskRules.map((rule) => rule.id === nextRule.id ? nextRule : rule)
            : [...taskRules, nextRule],
          nextRule.isActive ? nextRule.id : null,
        );
        setTaskRules(rulesToSave);
      }
      await fetchApi(`/api/tenant-settings/${encodeURIComponent(TASK_ASSIGNMENT_RULES_KEY)}`, {
        method: 'PUT',
        body: JSON.stringify({ value: JSON.stringify(rulesToSave), category: 'task-assignment' }),
      });
      if (ruleDraftKey) {
        try { localStorage.removeItem(ruleDraftKey); } catch { /* Storage may be unavailable. */ }
      }
      notify.success('Task assignment rules saved.');
      setShowTaskRules(false);
    } catch (error) {
      notify.error(error?.message || 'Failed to save task assignment rules.');
    } finally {
      setTaskRulesSaving(false);
    }
  };

  const addTaskRule = () => {
    if (taskRuleNameError) {
      setTaskRuleNameTouched(true);
      return;
    }
    if (!taskRuleDraft.name.trim() || !Array.isArray(taskRuleDraft.mappings) || taskRuleDraft.mappings.length === 0 || taskRuleDraft.mappings.some((mapping) => !mapping.assignerRole || !mapping.assigneeRole)) {
      setTaskRuleNameTouched(true);
      notify.error('Enter a rule name and complete each role mapping.');
      return;
    }
    setTaskRules((current) => {
      const nextRule = { ...taskRuleDraft, name: taskRuleDraft.name.trim() };
      const nextRules = current.some((rule) => rule.id === nextRule.id)
        ? current.map((rule) => rule.id === nextRule.id ? nextRule : rule)
        : [...current, nextRule];
      return normalizeTaskAssignmentRules(nextRules, nextRule.isActive ? nextRule.id : null);
    });
    setTaskRuleDraft(emptyTaskRuleDraft());
    setTaskRuleNameTouched(false);
  };

  const editTaskRule = (rule) => setTaskRuleDraft({
    id: rule.id,
    name: rule.name || '',
    mappings: Array.isArray(rule.mappings) ? rule.mappings : [{ assignerRole: rule.assignerRole || 'ADMIN', assigneeRole: rule.assigneeRole || 'MANAGER' }],
    isActive: rule.isActive !== false,
    isDefault: rule.isDefault === true,
  });

  const setTaskRuleActive = (ruleId) => {
    setTaskRules((current) => normalizeTaskAssignmentRules(current, ruleId));
  };

  const updateTaskRuleMapping = (index, key, value) => {
    setTaskRuleDraft((current) => ({ ...current, mappings: current.mappings.map((mapping, mappingIndex) => mappingIndex === index ? { ...mapping, [key]: value } : mapping) }));
  };

  const addTaskRuleMapping = () => {
    setTaskRuleDraft((current) => ({ ...current, mappings: [...current.mappings, { assignerRole: 'ADMIN', assigneeRole: 'MANAGER' }] }));
  };

  const removeTaskRuleMapping = (index) => {
    setTaskRuleDraft((current) => ({ ...current, mappings: current.mappings.filter((_, mappingIndex) => mappingIndex !== index) }));
  };

  const openCreate = () => {
    let draft = EMPTY_FORM;
    if (taskDraftKey) {
      try {
        const saved = JSON.parse(localStorage.getItem(taskDraftKey));
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
          draft = { ...EMPTY_FORM, ...saved, tagIds: Array.isArray(saved.tagIds) ? saved.tagIds : [] };
        }
      } catch { /* Ignore an invalid or unavailable draft. */ }
    }
    setNewTask(draft);
    setTaskNameError('');
    setTaskContext(null);
    setShowTagPicker(false);
    setCreating(true);
  };

  const clearCreateDraft = () => {
    if (taskDraftKey) {
      try { localStorage.removeItem(taskDraftKey); } catch { /* Storage may be unavailable. */ }
    }
    setNewTask(EMPTY_FORM);
    setTaskNameError('');
  };

  const closeCreate = () => {
    setCreating(false);
    setTaskContext(null);
    setShowTagPicker(false);
    const returnTo = travelTaskReturnToRef.current;
    travelTaskReturnToRef.current = '';
    if (isTravel && returnTo) navigate(returnTo);
  };

  const createTask = async (e) => {
    e.preventDefault();
    if (isGeneric && !/^[A-Za-z ]+$/.test(newTask.title.trim())) {
      setTaskNameError('Task name can contain only letters and spaces.');
      return;
    }
    try {
      // #313: <input type="datetime-local"> returns a wall-clock string
      // ("2026-05-20T15:30") with no timezone. Sending it bare to the server
      // makes Node `new Date(...)` interpret it as UTC, and the IST display
      // path then adds +5:30, breaking the round-trip. Convert via the
      // browser's local Date so the saved value is a real ISO timestamp.
      const payload = {
        title: newTask.title,
        status: newTask.status,
        priority: newTask.priority,
        // Optional — omitted entirely when blank so the POST body matches the
        // pre-existing shape for anyone who doesn't use the new fields.
        type: newTask.type || undefined,
        outcome: isGeneric ? undefined : (newTask.outcome || undefined),
        dueDate: newTask.dueDate ? new Date(newTask.dueDate).toISOString() : null,
        completedAt: isGeneric && newTask.completedAt
          ? new Date(newTask.completedAt).toISOString()
          : undefined,
        // Tags + description are packed into the notes field using a sentinel
        // prefix so no schema migration is needed.
        notes: encodeNotes(newTask.tagIds, newTask.description, newTask.resolutionNote),
        contactId: newTask.contactId || undefined,
        // Explicit reminder context lets the backend resolve the matching
        // diagnostic notification only after this task is created.
        sourceDiagnosticId: newTask.sourceDiagnosticId || undefined,
        // Backend reads `targetUserId` → Task.userId (stripDangerous deletes a
        // raw `userId` from the body). Only send when an assignee was picked.
        targetUserId: newTask.assignedToId || undefined,
      };
      const created = await fetchApi('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
      if (taskDraftKey) {
        try { localStorage.removeItem(taskDraftKey); } catch { /* Storage may be unavailable. */ }
      }
      setNewTask(EMPTY_FORM);
      setTaskContext(null);
      setCreating(false);
      setShowTagPicker(false);
      if (isTravel) {
        setLastAssignmentNotice(created?.notificationResults || null);
      }
      loadData();
      // #625: invalidate sidebar counters so the My Tasks badge bumps.
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
    } catch (err) {
      notify.error('Failed to create task');
    }
  };

  const updateTaskStatus = async (task, status) => {
    if (!task || task.status === status) return;
    if (status === 'Completed') {
      await markComplete(task);
      return;
    }
    try {
      const decoded = decodeNotes(task.notes || '');
      const updated = await fetchApi(`/api/tasks/${task.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: task.title,
          status,
          priority: task.priority || 'Medium',
          type: task.type || null,
          outcome: task.outcome || null,
          dueDate: task.dueDate || null,
          notes: encodeNotes(decoded.tagIds, decoded.description, decoded.resolutionNote),
          targetUserId: task.userId || '',
        }),
      });
      if (selectedTask?.id === task.id) setSelectedTask(updated);
      await loadData();
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
      notify.success(`Task moved to ${status}`);
    } catch (err) {
      console.error(err);
      notify.error('Failed to update task status');
    }
  };

  const markComplete = async (taskOrId) => {
    const task = typeof taskOrId === 'object' ? taskOrId : tasks.find((t) => t.id === taskOrId) || selectedTask;
    const id = typeof taskOrId === 'object' ? taskOrId.id : taskOrId;
    const decoded = decodeNotes(task?.notes || '');
    const resolutionNote = await notify.prompt({
      title: 'Resolve task',
      message: 'Add a short resolution note before marking this task complete.',
      defaultValue: decoded.resolutionNote || '',
      placeholder: 'What was done / outcome?',
      confirmText: 'Resolve',
    });
    if (resolutionNote === null) return;
    try {
      const notes = encodeNotes(decoded.tagIds, decoded.description, String(resolutionNote || '').trim());
      const updated = await fetchApi(`/api/tasks/${id}/complete`, {
        method: 'PUT',
        body: JSON.stringify({ notes }),
      });
      if (selectedTask?.id === id) {
        setSelectedTask(updated || { ...selectedTask, status: 'Completed', notes });
      }
      await loadData();
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
      notify.success('Task resolved');
    } catch (err) {
      console.error(err);
      notify.error('Failed to resolve task');
    }
  };

  const handleTagPick = (tag) => {
    if (newTask.tagIds.includes(tag.id)) return;
    setNewTask((prev) => ({ ...prev, tagIds: [...prev.tagIds, tag.id] }));
    setShowTagPicker(false);
  };

  const handleTagCreate = async (name) => {
    try {
      // POST /patients/tags returns { tag: {id,name,color}, created: bool }
      const res = await fetchApi('/api/wellness/patients/tags', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      if (res?.tag) {
        setAllTags((prev) => {
          if (prev.find((t) => t.id === res.tag.id)) return prev;
          return [...prev, res.tag];
        });
        setNewTask((prev) => ({
          ...prev,
          tagIds: prev.tagIds.includes(res.tag.id)
            ? prev.tagIds
            : [...prev.tagIds, res.tag.id],
        }));
      }
    } catch {
      notify.error('Failed to create tag');
    }
    setShowTagPicker(false);
  };

  const removeTag = (tagId) => {
    setNewTask((prev) => ({ ...prev, tagIds: prev.tagIds.filter((id) => id !== tagId) }));
  };

  const assigneeName = (task) => task?.user?.name || task?.user?.email || 'Unassigned';
  const canResolveTask = (task) => canUpdateTasks || (task?.userId && Number(task.userId) === Number(currentUserId));

  const openTaskDetails = useCallback((task) => {
    const decoded = decodeNotes(task.notes);
    const normalizedStatus = isTravel && task.status === 'In Progress' ? 'In Process' : (task.status || 'Pending');
    setSelectedTask(task);
    setEditingTask(false);
    setEditTask({
      title: task.title || '',
      status: normalizedStatus,
      priority: normalizePriority(task.priority),
      type: task.type || '',
      outcome: task.outcome || '',
      dueDate: formatDateTimeLocal(task.dueDate),
      completedAt: '',
      assignedToId: task.userId ? String(task.userId) : '',
      tagIds: decoded.tagIds,
      description: decoded.description,
      resolutionNote: decoded.resolutionNote,
    });
  }, [isTravel]);

  useEffect(() => {
    if (!searchParams.has('taskId')) return;
    const requestedTaskId = Number(searchParams.get('taskId'));
    if (!Number.isFinite(requestedTaskId)) return;

    const requestedTask = tasks.find((task) => Number(task.id) === requestedTaskId);
    if (!requestedTask) return;

    openTaskDetails(requestedTask);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('taskId');
    setSearchParams(nextParams, { replace: true });
  }, [openTaskDetails, searchParams, setSearchParams, tasks]);

  const closeTaskDetails = () => {
    setSelectedTask(null);
    setEditingTask(false);
  };

  const saveTaskChanges = async () => {
    if (!selectedTask) return;
    if (isGeneric && !/^[A-Za-z ]+$/.test(editTask.title.trim())) {
      notify.error('Task name can contain only letters and spaces.');
      return;
    }
    try {
      const payload = {
        title: editTask.title,
        status: editTask.status,
        priority: editTask.priority,
        // Sent as null (not undefined) so clearing the field on an existing
        // task actually clears the stored column.
        type: editTask.type || null,
        outcome: editTask.outcome || null,
        dueDate: editTask.dueDate ? new Date(editTask.dueDate).toISOString() : null,
        notes: encodeNotes(editTask.tagIds, editTask.description, editTask.resolutionNote),
        ...(isGeneric
          ? (canAssignGenericTasks ? { targetUserId: editTask.assignedToId || '' } : {})
          : { targetUserId: editTask.assignedToId || '' }),
      };
      const updated = await fetchApi(`/api/tasks/${selectedTask.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setSelectedTask(updated);
      setEditingTask(false);
      await loadData();
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
      notify.success('Task updated');
    } catch (err) {
      console.error(err);
      notify.error('Failed to update task');
    }
  };

  const deleteTask = async () => {
    if (!selectedTask) return;
    const ok = await notify.confirm({
      title: 'Delete task?',
      message: `Delete "${selectedTask.title}" from the queue?`,
      confirmText: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/tasks/${selectedTask.id}`, { method: 'DELETE' });
      closeTaskDetails();
      await loadData();
      window.dispatchEvent(new CustomEvent('sidebar:counts-changed'));
      notify.success('Task deleted');
    } catch (err) {
      console.error(err);
      notify.error('Failed to delete task');
    }
  };

  const selectedTags = allTags.filter((t) => newTask.tagIds.includes(t.id));

  const PRIORITY_ORDER = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  // Unfiltered splits. The counter chips read from these so they always show
  // the true queue size — a chip that shrank to match its own filter would
  // make it impossible to tell what clearing the filter would bring back.
  const allActiveTasks = tasks
    .filter(t => isOpenStatus(t.status))
    .sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 99) - (PRIORITY_ORDER[b.priority] ?? 99));
  const allCompletedTasks = tasks.filter(t => t.status === 'Completed');
  const pendingCount = tasks.filter((t) => t.status === 'Pending').length;
  const pendingAndInProgressCount = tasks.filter((t) => ['Pending', 'In Progress'].includes(t.status)).length;
  const allTasksCount = (activeTotal || completedTotal)
    ? activeTotal + completedTotal
    : pendingAndInProgressCount + allCompletedTasks.length;
  const inProgressCount = allActiveTasks.filter(t => t.status === 'In Progress').length;

  const criticalCount = allActiveTasks.filter(t => normalizePriority(t.priority) === 'Critical').length;
  const highCount = allActiveTasks.filter(t => normalizePriority(t.priority) === 'High').length;
  const overdueCount = allActiveTasks.filter(isOverdue).length;

  // ── Filtering ──────────────────────────────────────────────────────
  const matchesFilters = (t) => {
    if (filters.priority && normalizePriority(t.priority) !== filters.priority) return false;
    if (filters.overdueOnly && !isOverdue(t)) return false;

    if (isGeneric && filters.assignment) {
      const isAssignedToMe = Number(t.userId) === Number(currentUserId);
      const isAssignedByMe = Number(t.createdById) === Number(currentUserId)
        && Number(t.userId) !== Number(currentUserId);
      if (filters.assignment === 'assigned-to-me' && !isAssignedToMe) return false;
      if (filters.assignment === 'assigned-by-me' && !isAssignedByMe) return false;
    }

    if (filters.type) {
      const type = t.type || '';
      // `__none` finds the legacy rows written before Type existed — the ones
      // the visit reports can only match on their title.
      if (filters.type === '__none' ? Boolean(type) : type !== filters.type) return false;
    }

    if (filters.assignee) {
      const uid = t.userId ? String(t.userId) : 'unassigned';
      if (uid !== filters.assignee) return false;
    }

    if (filters.due) {
      if (filters.due === 'nodate') {
        if (t.dueDate) return false;
      } else {
        if (!t.dueDate) return false;
        const due = new Date(t.dueDate);
        if (Number.isNaN(due.getTime())) return false;
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const endOfToday = new Date(startOfToday.getTime() + 86_400_000 - 1);
        if (filters.due === 'today' && (due < startOfToday || due > endOfToday)) return false;
        if (filters.due === 'week' && (due < startOfToday || due > new Date(startOfToday.getTime() + 7 * 86_400_000))) return false;
      }
    }

    if (filters.q) {
      const needle = filters.q.trim().toLowerCase();
      const decoded = decodeNotes(t.notes);
      const haystack = [
        t.title,
        decoded.description,
        decoded.resolutionNote,
        t.contact?.name,
        t.contact?.email,
        t.user?.name,
        t.type,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!haystack.includes(needle)) return false;
    }

    return true;
  };

  const statMatches = (task) => {
    if (selectedStat === 'pending') return task.status === 'Pending';
    if (selectedStat === 'progress') return task.status === 'In Progress';
    if (selectedStat === 'completed') return task.status === 'Completed';
    if (selectedStat === 'critical') return normalizePriority(task.priority) === 'Critical';
    if (selectedStat === 'high') return normalizePriority(task.priority) === 'High';
    if (selectedStat === 'overdue') return isOverdue(task);
    return true;
  };
  const activeTasks = (isGeneric && selectedStat === 'completed' ? allCompletedTasks
    : isGeneric && selectedStat === 'all' ? [...allActiveTasks, ...allCompletedTasks] : allActiveTasks)
    .filter(task => matchesFilters(task) && statMatches(task));
  const completedTasks = allCompletedTasks.filter(matchesFilters);

  const filtersActive = Boolean(
    filters.q || filters.priority || filters.type || filters.assignee || filters.assignment || filters.due || filters.overdueOnly || (selectedStat !== 'all' && selectedStat),
  );
  const clearFilters = () => { setFilters(EMPTY_FILTERS); setSelectedStat('all'); };
  const toggleStat = (stat) => setSelectedStat(current => current === stat ? 'all' : stat);
  const togglePriority = (p) =>
    setFilters((f) => ({ ...f, priority: f.priority === p ? '' : p }));
  const toggleOverdue = () => setFilters((f) => ({ ...f, overdueOnly: !f.overdueOnly }));

  // Assignee options come from the queue itself rather than /api/staff — that
  // endpoint is only loaded for the travel vertical, and deriving them here
  // guarantees every option actually matches at least one row.
  const assigneeOptions = Array.from(
    tasks.reduce((map, t) => {
      const id = t.userId ? String(t.userId) : 'unassigned';
      if (!map.has(id)) {
        map.set(id, t.user?.name || t.user?.email || (t.userId ? `User #${t.userId}` : 'Unassigned'));
      }
      return map;
    }, new Map()),
  ).sort((a, b) => String(a[1]).localeCompare(String(b[1])));

  // Priority color for the priority select dropdown value
  const priorityColor = {
    Critical: '#ef4444',
    High: '#f97316',
    Medium: '#3b82f6',
    Low: '#64748b',
  }[newTask.priority] || '#3b82f6';
  const statusOptions = isTravel ? TRAVEL_STATUS_OPTIONS : DEFAULT_STATUS_OPTIONS;
  const selectedAssignee = assignableStaff.find((s) => String(s.id) === String(newTask.assignedToId));
  const travelNotifyReady = {
    assignee: Boolean(newTask.assignedToId),
    dueDate: Boolean(newTask.dueDate),
    email: Boolean(notificationReadiness?.email?.configured && selectedAssignee?.email),
    whatsapp: Boolean(notificationReadiness?.whatsapp?.configured && selectedAssignee?.phone),
  };
  const travelNotifyIssues = [
    !travelNotifyReady.assignee ? 'Pick one assignee' : '',
    !travelNotifyReady.dueDate ? 'Set a due date/time' : '',
    newTask.assignedToId && !selectedAssignee?.email ? 'Assignee has no email address' : '',
    newTask.assignedToId && !selectedAssignee?.phone ? 'Assignee has no phone number for WhatsApp' : '',
    notificationReadiness?.email && !notificationReadiness.email.configured ? notificationReadiness.email.reason : '',
    notificationReadiness?.whatsapp && !notificationReadiness.whatsapp.configured ? notificationReadiness.whatsapp.reason : '',
  ].filter(Boolean);

  return (
    <div className={`tasks-page${isGeneric ? ' tasks-page--generic' : ''}`} style={{ padding: '2rem', minHeight: '100%', boxSizing: 'border-box', animation: 'fadeIn 0.5s ease-out' }}>
      <DashboardBackLink />
      <header style={{ marginBottom: isGeneric ? '1rem' : '2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: '2rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <Flame size={26} color="var(--accent-color)" /> Agent Task Queue
            {isGeneric && <PageHeaderInfo popover description="Prioritized daily follow-ups and outbound activity directives." />}
          </h1>
          {!isGeneric && (
            <p style={{ color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
              Prioritized daily follow-ups and outbound activity directives.
            </p>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          {isGeneric && tasks.length > 0 && (
            <label className={`tasks-filterbar__search tasks-header-search--generic${filters.q ? ' is-active' : ''}`}>
              <Search size={14} />
              <input
                type="search"
                aria-label="Search tasks"
                placeholder="Search title, notes, client…"
                value={filters.q}
                onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
              />
            </label>
          )}
          {isGeneric && (
            <button
              type="button"
              onClick={() => setShowTaskHistory(true)}
              className="btn-secondary"
              aria-haspopup="dialog"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0.65rem 1.1rem', fontWeight: 600, fontSize: '0.875rem' }}
            >
              <History size={14} /> Task History
            </button>
          )}
          {isGeneric && role === 'ADMIN' && (
            <button
              type="button"
              onClick={openTaskRules}
              className="btn-secondary"
              aria-haspopup="dialog"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0.65rem 1.1rem', fontWeight: 600, fontSize: '0.875rem' }}
            >
              <Settings2 size={14} /> Task Rules
            </button>
          )}
          {canCreateTasks && (
          <button
            id="open-create-task-btn"
            type="button"
            onClick={openCreate}
            aria-label="Create a new task"
            style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              padding: '0.65rem 1.1rem', borderRadius: 6, fontWeight: 600, fontSize: '0.875rem',
              background: 'var(--primary-color, var(--accent-color))',
              color: 'var(--accent-text, #fff)',
              border: '1px solid var(--primary-color, var(--accent-color))',
              cursor: 'pointer',
            }}
          >
            <Plus size={14} /> Create Task
          </button>
          )}
        </div>
      </header>

      {/* Counter chips double as one-click filters — the number you want to act
          on is the thing you click. Counts stay unfiltered so the chips always
          describe the whole queue, not the slice currently on screen. */}
      {isTravel && lastAssignmentNotice && (
        <div
          role="status"
          style={{
            margin: '-0.75rem 0 1.25rem',
            padding: '0.85rem 1rem',
            border: '1px solid var(--border-color)',
            borderRadius: 8,
            background: 'var(--surface-color)',
            color: 'var(--text-primary)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
          }}
        >
          <strong style={{ fontSize: '0.9rem' }}>Assignment notification status</strong>
          {lastAssignmentNotice.reason && (
            <span style={{ color: '#f97316', fontSize: '0.82rem' }}>{lastAssignmentNotice.reason}</span>
          )}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            {(lastAssignmentNotice.channels || []).map((ch) => {
              const good = ['sent', 'queued'].includes(ch.status);
              return (
                <span
                  key={`${ch.channel}-${ch.recipient || ch.reason}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '0.28rem 0.55rem',
                    borderRadius: 999,
                    fontSize: '0.75rem',
                    border: `1px solid ${good ? '#22c55e55' : '#f9731655'}`,
                    color: good ? '#16a34a' : '#f97316',
                    background: good ? 'rgba(34,197,94,0.08)' : 'rgba(249,115,22,0.08)',
                  }}
                >
                  {ch.channel === 'email' ? <Mail size={12} /> : <MessageCircle size={12} />}
                  {ch.channel}: {ch.status}{ch.reason ? ` - ${ch.reason}` : ''}
                </span>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setLastAssignmentNotice(null)}
            className="btn-secondary"
            style={{ alignSelf: 'flex-start', padding: '0.3rem 0.55rem', fontSize: '0.75rem' }}
          >
            Dismiss
          </button>
        </div>
      )}

      <div className={isGeneric ? 'tasks-controls-row--generic' : 'tasks-controls-stack'}>
      {tasks.length > 0 && (
        isGeneric ? (
          <div className="tasks-summary-chips--generic" role="group" aria-label="Task summary">
            <CompactStatChip icon={Flame} label="ALL TASKS" value={allTasksCount} color="var(--primary-color, var(--accent-color))" active={selectedStat === 'all'} onClick={() => toggleStat('all')} />
            <CompactStatChip icon={Clock} label="TOTAL PENDING" value={pendingCount} color="var(--accent-color)" active={selectedStat === 'pending'} onClick={() => toggleStat('pending')} />
            <CompactStatChip icon={Clock} label="IN PROGRESS" value={inProgressCount} color="#0284c7" active={selectedStat === 'progress'} onClick={() => toggleStat('progress')} />
            <CompactStatChip icon={CheckCircle2} label="COMPLETED TASKS" value={allCompletedTasks.length} color="#059669" active={selectedStat === 'completed'} onClick={() => toggleStat('completed')} />
            <CompactStatChip icon={AlertTriangle} label="CRITICAL" value={criticalCount} color="#dc2626" active={selectedStat === 'critical'} onClick={() => toggleStat('critical')} />
            <CompactStatChip icon={Flame} label="HIGH PRIORITY" value={highCount} color="#ea580c" active={selectedStat === 'high'} onClick={() => toggleStat('high')} />
            <CompactStatChip icon={AlertTriangle} label="OVERDUE" value={overdueCount} color="#ef4444" active={selectedStat === 'overdue'} onClick={() => toggleStat('overdue')} />
          </div>
        ) : <div className="tasks-chips" role="group" aria-label="Filter the queue">
          {criticalCount > 0 && (
            <button
              type="button"
              className={`tasks-chip tasks-chip--critical${filters.priority === 'Critical' ? ' is-active' : ''}`}
              aria-pressed={filters.priority === 'Critical'}
              onClick={() => togglePriority('Critical')}
            >
              🔴 {criticalCount} Critical
            </button>
          )}
          {highCount > 0 && (
            <button
              type="button"
              className={`tasks-chip tasks-chip--high${filters.priority === 'High' ? ' is-active' : ''}`}
              aria-pressed={filters.priority === 'High'}
              onClick={() => togglePriority('High')}
            >
              🟠 {highCount} High
            </button>
          )}
          {overdueCount > 0 && (
            <button
              type="button"
              className={`tasks-chip tasks-chip--overdue${filters.overdueOnly ? ' is-active' : ''}`}
              aria-pressed={filters.overdueOnly}
              onClick={toggleOverdue}
            >
              <AlertTriangle size={12} /> {overdueCount} Overdue
            </button>
          )}
          <button
            type="button"
            className={`tasks-chip${!filtersActive ? ' is-active' : ''}`}
            aria-pressed={!filtersActive}
            onClick={clearFilters}
          >
            {allActiveTasks.length} total pending
          </button>
        </div>
      )}

      {/* Filter bar */}
      {tasks.length > 0 && (
        <div className={`tasks-filterbar${isGeneric ? ' tasks-filterbar--generic' : ''}`}>
          {!isGeneric && <label className="tasks-filterbar__search">
            <Search size={14} />
            <input
              type="search"
              aria-label="Search tasks"
              placeholder="Search title, notes, client…"
              value={filters.q}
              onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
            />
          </label>}

          {isGeneric ? <details className="tasks-priority-picker"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }}
            onKeyDown={(event) => {
              const picker = event.currentTarget;
              const trigger = picker.querySelector('summary');
              if (event.key === 'Escape') {
                if (picker.open) {
                  event.preventDefault();
                  picker.open = false;
                  trigger.focus();
                }
                return;
              }
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const options = [...picker.querySelectorAll('button')];
              const currentIndex = options.indexOf(document.activeElement);
              const selectedIndex = options.findIndex((option) => option.getAttribute('aria-pressed') === 'true');
              let nextIndex;
              if (event.key === 'Home') nextIndex = 0;
              else if (event.key === 'End') nextIndex = options.length - 1;
              else if (currentIndex < 0) nextIndex = Math.max(0, selectedIndex);
              else nextIndex = (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
              picker.open = true;
              options[nextIndex]?.focus();
            }}>
            <summary role="button" aria-label="Filter by priority" className={`input-field${filters.priority ? ' tasks-filterbar__field--active' : ''}`} style={filters.priority ? { color: PRIORITY_CONFIG[filters.priority]?.color, fontWeight: 600 } : undefined}>
              {filters.priority || 'Any priority'} <ChevronDown size={14} />
            </summary>
            <div className="tasks-priority-picker__menu">
              {['', ...Object.keys(PRIORITY_CONFIG)].map((priority) => (
                <button key={priority} type="button" className="tasks-priority-picker__option"
                  style={priority ? { '--priority-color': PRIORITY_CONFIG[priority].color, '--priority-bg': PRIORITY_CONFIG[priority].bg } : undefined}
                  aria-current={filters.priority === priority ? 'true' : undefined}
                  aria-pressed={filters.priority === priority}
                  onClick={(event) => {
                    setFilters((f) => ({ ...f, priority }));
                    const picker = event.currentTarget.closest('details');
                    picker.open = false;
                    picker.querySelector('summary').focus();
                  }}>
                  {priority || 'Any priority'}
                </button>
              ))}
            </div>
          </details> : <select
            aria-label="Filter by priority"
            className={`input-field${isGeneric ? ' tasks-filterbar__priority' : ''}${isGeneric && filters.priority ? ' tasks-filterbar__field--active' : ''}`}
            style={isGeneric && filters.priority ? { color: PRIORITY_CONFIG[filters.priority]?.color, fontWeight: 600 } : undefined}
            value={filters.priority}
            onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value }))}
          >
            <option value="">Any priority</option>
            {Object.entries(PRIORITY_CONFIG).map(([priority, config]) => (
              <option key={priority} value={priority} style={isGeneric ? { color: config.color, backgroundColor: '#fff', fontWeight: 600 } : undefined}>
                {priority}
              </option>
            ))}
          </select>}

          <select
            aria-label="Filter by type"
            className={`input-field${isGeneric && filters.type ? ' tasks-filterbar__field--active' : ''}`}
            value={filters.type}
            onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value }))}
          >
            <option value="">Any type</option>
            {TASK_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            {!isGeneric && <option value="__none">No type set</option>}
          </select>

          <select
            aria-label="Filter by due date"
            className={`input-field${isGeneric ? ' tasks-filterbar__due' : ''}${isGeneric && filters.due ? ' tasks-filterbar__field--active' : ''}`}
            value={filters.due}
            onChange={(e) => setFilters((f) => ({ ...f, due: e.target.value }))}
          >
            {DUE_FILTERS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
          </select>

          {isGeneric && role === 'MANAGER' && (
            <select
              aria-label="Filter by task assignment"
              className={`input-field${filters.assignment ? ' tasks-filterbar__field--active' : ''}`}
              value={filters.assignment}
              onChange={(e) => setFilters((f) => ({ ...f, assignment: e.target.value }))}
            >
              <option value="">All assignments</option>
              <option value="assigned-to-me">Assigned to me</option>
              <option value="assigned-by-me">Assigned to others</option>
            </select>
          )}

          {assigneeOptions.length > 1 && (
            <select
              aria-label="Filter by assignee"
              className={`input-field${isGeneric && filters.assignee ? ' tasks-filterbar__field--active' : ''}`}
              value={filters.assignee}
              onChange={(e) => setFilters((f) => ({ ...f, assignee: e.target.value }))}
            >
              <option value="">Anyone</option>
              {assigneeOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}

          {filtersActive && (
            <>
              {!isGeneric && <span className="tasks-filterbar__count">{activeTasks.length} of {allActiveTasks.length} shown</span>}
              <button type="button" className={isGeneric ? 'tasks-filterbar__refresh' : 'tasks-filterbar__clear'} onClick={clearFilters} aria-label={isGeneric ? 'Clear filters' : undefined} title={isGeneric ? 'Clear filters' : undefined}>
                {isGeneric ? <RefreshCw size={14} /> : <><X size={13} /> Clear</>}
              </button>
            </>
          )}
        </div>
      )}
      </div>

      {/* #893: Queue + Completed are now the full width. The Enqueue Activity
         form lives in the drawer below, opened by the header CTA. */}
      <div className="tasks-content-stack" style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>

        {/* Active Queue */}
        <div
          className={isGeneric
            ? 'tasks-active-queue-card tasks-active-queue-card--generic'
            : 'card tasks-active-queue-card'}
          style={{ padding: '2rem' }}
        >
          {isGeneric ? (
            null
          ) : (
            <h3 style={{ fontSize: '1.15rem', fontWeight: '600', marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <Phone size={20} color="var(--danger-color)" /> Active Priority Queue
            </h3>
          )}
          <div className="tasks-active-queue-list" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {activeTasks.length === 0 ? (
              // "Nothing matched" and "nothing to do" are different states —
              // showing "Excellent work" over a filter that hid everything is a
              // lie the user then has to debug.
              (selectedStat === 'completed' ? allCompletedTasks.length : selectedStat === 'all' ? allActiveTasks.length + allCompletedTasks.length : allActiveTasks.length) > 0 ? (
                <p id="empty-filtered-msg" className={isGeneric ? 'tasks-empty-queue-message' : undefined} style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem', ...(isGeneric ? { fontSize: '1.25rem', fontWeight: 600 } : {}) }}>
                  No tasks match these filters.{' '}
                  {!isGeneric && <button type="button" className="tasks-filterbar__clear" onClick={clearFilters}>
                    <X size={13} /> Clear filters
                  </button>}
                </p>
              ) : (
                <p id="empty-queue-msg" className={isGeneric ? 'tasks-empty-queue-message' : undefined} style={{ color: 'var(--text-secondary)', textAlign: 'center', padding: '2rem', ...(isGeneric ? { fontSize: '1.25rem', fontWeight: 600 } : {}) }}>
                  Queue is empty. Excellent work.
                </p>
              )
            ) : activeTasks.map(t => {
              const cfg = PRIORITY_CONFIG[t.priority] || PRIORITY_CONFIG.Medium;
              const overdue = isOverdue(t);
              const decoded = decodeNotes(t.notes);
              return (
                <div key={t.id} className="tasks-queue-item" style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '1.25rem', background: cfg.bg,
                  borderLeft: `4px solid ${cfg.border}`, borderRadius: '0 8px 8px 0',
                  transition: '0.2s', position: 'relative',
                  boxShadow: t.priority === 'Critical' ? `0 0 12px ${cfg.color}22` : 'none',
                }}>
                  <div className="tasks-queue-item__main" style={{ flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.35rem', flexWrap: 'wrap' }}>
                      <h4 className="tasks-queue-item__title" style={{ fontWeight: '600', fontSize: '1rem', margin: 0 }}>{t.title}</h4>
                      <PriorityBadge priority={t.priority} />
                      {isGeneric && <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.7rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>{t.status || 'Pending'}</span>}
                      {isGeneric && t.type && <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.7rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>{t.type}</span>}
                      {overdue && (
                        <span style={{ padding: '0.15rem 0.5rem', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 'bold', background: 'rgba(239,68,68,0.15)', color: '#ef4444', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                          <AlertTriangle size={10} /> OVERDUE
                        </span>
                      )}
                    </div>
                    {t.contact && (
                      <p className="tasks-queue-item__meta" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.4rem', margin: '0 0 0.2rem' }}>
                        <Search size={12} /> {t.contact.name} • {t.contact.email}
                      </p>
                    )}
                    {t.dueDate && (
                      <p className="tasks-queue-item__meta" style={{ fontSize: '0.8rem', color: overdue ? '#ef4444' : 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.4rem', margin: 0 }}>
                        <Clock size={12} /> {new Date(t.dueDate).toLocaleString()}
                      </p>
                    )}
                    <p className="tasks-queue-item__meta" style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.4rem', margin: '0.2rem 0 0' }}>
                      <UserRound size={12} /> Assigned to {assigneeName(t)}
                    </p>
                    {isTravel && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.65rem' }} aria-label="Task status">
                        {TRAVEL_STATUS_OPTIONS.map((status) => {
                          const active = t.status === status;
                          return (
                            <button
                              key={status}
                              type="button"
                              onClick={() => updateTaskStatus(t, status)}
                              aria-pressed={active}
                              disabled={active}
                              style={{
                                padding: '0.35rem 0.65rem',
                                borderRadius: 6,
                                border: active ? '1px solid var(--primary-color, var(--accent-color))' : '1px solid var(--border-color)',
                                background: active ? 'var(--primary-color, var(--accent-color))' : 'var(--surface-color)',
                                color: active ? 'var(--accent-text, #fff)' : 'var(--text-primary)',
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                cursor: active ? 'default' : 'pointer',
                              }}
                            >
                              {status}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {decoded.description && (
                      <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '0.45rem 0 0', maxWidth: 760, lineHeight: 1.45 }}>
                        {decoded.description.length > 170 ? `${decoded.description.slice(0, 170).trimEnd()}...` : decoded.description}
                      </p>
                    )}
                  </div>
                  <div className="tasks-queue-item__actions" style={{ display: 'flex', gap: '0.5rem', marginLeft: '1rem', flexShrink: 0 }}>
                    <button
                      onClick={() => openTaskDetails(t)}
                      className="btn-secondary"
                      style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.5rem 0.9rem', fontSize: '0.8rem', position: 'relative', zIndex: 10, pointerEvents: 'all' }}
                    >
                      <Eye size={14} /> Details
                    </button>
                    {t.status !== 'Completed' && canResolveTask(t) && (
                    <button
                      onClick={() => markComplete(t)}
                      className="btn-secondary"
                      style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', background: 'var(--success-color)', color: '#fff', border: 'none', padding: '0.5rem 0.9rem', fontSize: '0.8rem', position: 'relative', zIndex: 10, pointerEvents: 'all' }}
                    >
                      <CheckCircle2 size={14} /> Resolve
                    </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <Pager page={selectedStat === 'completed' ? completedPage : activePage} total={selectedStat === 'completed' ? (completedTotal || allCompletedTasks.length) : (activeTotal || allActiveTasks.length)} onChange={selectedStat === 'completed' ? setCompletedPage : setActivePage} label={selectedStat === 'all' ? 'Open tasks' : 'Active Priority Queue'} />
          {isGeneric && selectedStat === 'all' && <Pager page={completedPage} total={completedTotal || allCompletedTasks.length} onChange={setCompletedPage} label="Completed tasks" />}
        </div>

        {/* Completed Log */}
        {!isGeneric && <div className="card" style={{ padding: '2rem' }}>
          <h3 style={{ fontSize: '1.15rem', fontWeight: '600', marginBottom: '1.25rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <CheckCircle2 size={20} color="var(--success-color)" /> Completed Log
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
            {completedTasks.length === 0 ? (
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>No completed tasks yet.</p>
            ) : completedTasks.slice(0, 8).map(t => {
              const decoded = decodeNotes(t.notes);
              return (
                <div key={t.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', padding: '0.85rem 1rem', background: 'var(--subtle-bg-2, var(--surface-color))', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 650, color: 'var(--text-primary)', fontSize: '0.9rem' }}>{t.title}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.76rem' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Clock size={12} /> Completed {formatCompletedTimestamp(t.completedAt || t.updatedAt || t.createdAt)}</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Search size={12} /> {taskLeadLabel(t)}{t.contact?.email && t.contact?.name ? ` · ${t.contact.email}` : ''}</span>
                  </div>
                  <p style={{ margin: '0.55rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxWidth: 720 }}>
                    {decoded.resolutionNote || 'No resolution note was added.'}
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                  <span style={{ fontSize: '0.7rem', color: 'var(--success-color)', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                    <CheckCircle2 size={10} /> Resolved
                  </span>
                  <button type="button" onClick={() => openTaskDetails(t)} className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '0.35rem 0.65rem', fontSize: '0.75rem' }}>
                    <Eye size={12} /> Details
                  </button>
                </div>
              </div>
              );
            })}
          </div>
          <Pager page={completedPage} total={completedTotal || allCompletedTasks.length} onChange={setCompletedPage} label="Completed Log" />
        </div>}

        {isGeneric && showTaskHistory && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-history-title"
            onClick={(e) => { if (e.target === e.currentTarget) setShowTaskHistory(false); }}
            style={{
              position: 'fixed', inset: 0, zIndex: 1000,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: '1.25rem', background: 'rgba(15, 23, 42, 0.55)',
            }}
          >
            <div className="card task-history-modal" style={{ width: 'min(900px, 100%)', height: 'min(720px, calc(100vh - 3rem))', maxHeight: 'calc(100vh - 3rem)', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--modal-bg, #fff)', padding: '1.5rem' }}>
              <div style={{ display: 'flex', flex: '0 0 auto', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '1.25rem' }}>
                <h2 id="task-history-title" style={{ fontSize: '1.2rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem', margin: 0 }}>
                  <CheckCircle2 size={20} color="var(--success-color)" /> Completed Task
                </h2>
                <button type="button" onClick={() => setShowTaskHistory(false)} className="btn-secondary" aria-label="Close task history" style={{ padding: '0.4rem' }}>
                  <X size={16} />
                </button>
              </div>
              <div style={{ display: 'flex', flex: '1 1 auto', minHeight: 0, flexDirection: 'column', gap: '0.5rem', overflowY: 'auto', overflowX: 'hidden', paddingRight: '0.35rem' }}>
                {completedTasks.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>No completed tasks yet.</p>
                ) : completedTasks.slice(0, 8).map(t => {
                  const decoded = decodeNotes(t.notes);
                  return (
                    <div key={t.id} style={{ display: 'flex', width: '100%', boxSizing: 'border-box', minWidth: 0, justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', padding: '0.85rem 1rem', background: 'var(--subtle-bg-2, var(--surface-color))', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 650, color: 'var(--text-primary)', fontSize: '0.9rem' }}>{t.title}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.76rem' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Clock size={12} /> Completed {formatCompletedTimestamp(t.completedAt || t.updatedAt || t.createdAt)}</span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Search size={12} /> {taskLeadLabel(t)}{t.contact?.email && t.contact?.name ? ` · ${t.contact.email}` : ''}</span>
                        </div>
                        <p style={{ margin: '0.55rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxWidth: 720 }}>
                          {decoded.resolutionNote || 'No resolution note was added.'}
                        </p>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexShrink: 0 }}>
                        <span style={{ fontSize: '0.7rem', color: 'var(--success-color)', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                          <CheckCircle2 size={10} /> Resolved
                        </span>
                        <button type="button" onClick={() => { setShowTaskHistory(false); openTaskDetails(t); }} className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '0.35rem 0.65rem', fontSize: '0.75rem' }}>
                          <Eye size={12} /> Details
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <Pager page={completedPage} total={completedTotal || allCompletedTasks.length} onChange={setCompletedPage} label="Completed Log" />
            </div>
          </div>
        )}

        {isGeneric && role === 'ADMIN' && showTaskRules && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-rules-title"
            onClick={(e) => { if (e.target === e.currentTarget) setShowTaskRules(false); }}
            style={{ position: 'fixed', inset: 0, zIndex: 1001, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', background: 'rgba(15, 23, 42, 0.55)' }}
          >
            <div className="task-rules-modal" style={{ width: 'min(760px, 100%)', maxHeight: '90vh', boxSizing: 'border-box', overflow: 'hidden', background: 'var(--modal-bg, #fff)' }}>
              <div className="task-rules-modal__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
                <div>
                  <h2 id="task-rules-title" style={{ margin: 0, fontSize: '1.2rem' }}>Task assignment rules</h2>
                  <p style={{ margin: '0.3rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>Rules control which role can assign tasks to which role.</p>
                </div>
                <button type="button" onClick={() => setShowTaskRules(false)} className="btn-secondary" aria-label="Close task rules" style={{ padding: '0.4rem' }}><X size={16} /></button>
              </div>
              <div className="task-rules-modal__body">
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '1rem', marginBottom: '1rem' }}>
                <strong style={{ display: 'block', marginBottom: '0.65rem', fontSize: '0.85rem' }}>{taskRules.some((rule) => rule.id === taskRuleDraft.id) ? 'Edit assignment rule' : 'Add assignment rule'}</strong>
                <input value={taskRuleDraft.name} aria-label="Rule name" aria-invalid={taskRuleNameTouched && taskRuleNameError ? 'true' : undefined} aria-describedby={taskRuleNameTouched && taskRuleNameError ? 'task-rule-name-error' : undefined} onBlur={() => setTaskRuleNameTouched(true)} onChange={(e) => setTaskRuleDraft({ ...taskRuleDraft, name: e.target.value })} placeholder="Rule name" style={{ ...modalInputStyle, width: '100%', boxSizing: 'border-box', marginBottom: '0.6rem' }} />
                {taskRuleNameTouched && taskRuleNameError && <div id="task-rule-name-error" role="alert" style={{ color: '#dc2626', fontSize: '0.78rem', marginBottom: '0.6rem' }}>{taskRuleNameError}</div>}
                <div className="task-rule-mapping-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '0.5rem', fontSize: '0.75rem', fontWeight: 700, marginBottom: '0.35rem' }}><span>Who can assign</span><span>Whom can assign</span><span /></div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>{taskRuleDraft.mappings.map((mapping, index) => <div className="task-rule-mapping-grid" key={`draft-mapping-${index}`} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '0.5rem', alignItems: 'center' }}><select value={mapping.assignerRole} onChange={(e) => updateTaskRuleMapping(index, 'assignerRole', e.target.value)} style={modalInputStyle}>{genericRoleOptions.map((option) => <option key={option} value={option}>{genericRoleLabel(option)}</option>)}</select><select value={mapping.assigneeRole} onChange={(e) => updateTaskRuleMapping(index, 'assigneeRole', e.target.value)} style={modalInputStyle}>{genericTargetRoleOptions.map((option) => <option key={option} value={option}>{genericRoleLabel(option)}</option>)}</select><button type="button" onClick={() => removeTaskRuleMapping(index)} className="btn-secondary" aria-label="Remove role mapping" style={{ padding: '0.4rem', color: '#ef4444' }} disabled={taskRuleDraft.mappings.length === 1}><Trash2 size={13} /></button></div>)}</div>
                <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', marginTop: '0.6rem' }}><button type="button" onClick={addTaskRuleMapping} className="btn-secondary" style={{ whiteSpace: 'nowrap' }}><Plus size={14} /> Add mapping</button><button type="button" onClick={addTaskRule} className="btn-secondary" style={{ whiteSpace: 'nowrap' }}>{taskRules.some((rule) => rule.id === taskRuleDraft.id) ? <><Save size={14} /> Update rule mapping</> : <><Save size={14} /> Save rule mapping</>}</button></div>
                {taskRules.some((rule) => rule.id === taskRuleDraft.id) && <button type="button" onClick={() => setTaskRuleDraft({ id: `task-rule-${Date.now()}`, name: '', mappings: [{ assignerRole: 'ADMIN', assigneeRole: 'MANAGER' }], isActive: true, isDefault: false })} className="btn-secondary" style={{ marginTop: '0.55rem', fontSize: '0.75rem' }}>Cancel edit</button>}
              </div>
              <div style={{ padding: '0.8rem 1rem', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--subtle-bg-2, var(--surface-color))', marginBottom: '1rem' }}>
                <strong style={{ display: 'block', fontSize: '0.85rem', marginBottom: '0.55rem' }}>Default rule — current behavior</strong>
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '0.5rem', fontSize: '0.75rem' }}>
                  <span style={{ fontWeight: 700 }}>Rule name</span><span style={{ fontWeight: 700 }}>Who can assign</span><span style={{ fontWeight: 700 }}>Whom can assign</span>
                  {genericDefaultAssignmentRules.flatMap((rule) => rule.mappings.map((mapping, mappingIndex) => <React.Fragment key={`${rule.name}-${mappingIndex}`}><span>{mappingIndex === 0 ? rule.name : ''}</span><span>{mapping.assignerRole}</span><span>{mapping.assigneeRole}</span></React.Fragment>))}
                </div>
                <p style={{ margin: '0.55rem 0 0', color: 'var(--text-secondary)', fontSize: '0.75rem' }}>With no dynamic rules, this default keeps the current assignment behavior.</p>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1.25rem' }}>
                {taskRules.length === 0 ? <p style={{ color: 'var(--text-secondary)', fontSize: '0.82rem' }}>No dynamic rules created.</p> : taskRules.map((rule) => {
                  return <div key={rule.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', padding: '0.7rem 0.8rem', border: '1px solid var(--border-color)', borderRadius: 8 }}>
                    <div style={{ minWidth: 0, flex: 1 }}><strong style={{ fontSize: '0.82rem' }}>{rule.name}</strong><div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.75rem', marginTop: '0.25rem' }}><span>Who can assign</span><span>Whom can assign</span>{(Array.isArray(rule.mappings) ? rule.mappings : [{ assignerRole: rule.assignerRole, assigneeRole: rule.assigneeRole }]).map((mapping, mappingIndex) => <React.Fragment key={`${rule.id}-${mappingIndex}`}><span>{mapping.assignerRole}</span><span>{mapping.assigneeRole}</span></React.Fragment>)}</div></div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}><button type="button" className="btn-secondary" onClick={() => setTaskRuleActive(rule.id)} style={{ padding: '0.35rem 0.55rem', fontSize: '0.72rem' }}>{rule.isActive ? 'Active' : 'Set active'}</button><button type="button" className="btn-secondary" onClick={() => editTaskRule(rule)} aria-label={`Edit ${rule.name}`} style={{ padding: '0.35rem 0.55rem' }}><Edit3 size={13} /></button><button type="button" className="btn-secondary" onClick={() => setTaskRules((current) => normalizeTaskAssignmentRules(current.filter((item) => item.id !== rule.id)))} aria-label={`Remove ${rule.name}`} style={{ padding: '0.35rem 0.55rem', color: '#ef4444' }}><Trash2 size={13} /></button></div>
                  </div>;
                })}
              </div>
              </div>
              <div className="task-rules-modal__footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}><button type="button" onClick={clearTaskRulesDraft} className="btn-secondary" style={{ marginRight: 'auto' }}>Clear draft</button><button type="button" onClick={() => setShowTaskRules(false)} className="btn-secondary">Cancel</button><button type="button" onClick={saveTaskRules} className="btn-primary" disabled={taskRulesSaving}>{taskRulesSaving ? 'Saving…' : 'Save rule'}</button></div>
            </div>
          </div>
        )}

      </div>


      {isGeneric && showContactPicker && (
        <div role="dialog" aria-modal="true" aria-labelledby="task-contact-picker-title" onClick={(event) => { if (event.target === event.currentTarget) setShowContactPicker(false); }} style={{ position: 'fixed', inset: 0, zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem', background: 'rgba(15, 23, 42, 0.58)', backdropFilter: 'blur(3px)' }}>
          <div className="card" style={{ width: 'min(620px, 100%)', maxHeight: '78vh', display: 'flex', flexDirection: 'column', boxSizing: 'border-box', padding: '1.25rem', background: 'var(--modal-bg, #fff)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', marginBottom: '0.9rem' }}><div><h2 id="task-contact-picker-title" style={{ margin: 0, fontSize: '1.15rem' }}>Select lead/contact</h2><p style={{ margin: '0.25rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>Choose a lead or contact to link to this task.</p></div><button type="button" className="btn-secondary" aria-label="Close lead/contact picker" onClick={() => setShowContactPicker(false)} style={{ padding: '0.4rem' }}><X size={16} /></button></div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: '0.75rem', border: '1px solid var(--border-color)', borderRadius: 8, padding: '0.45rem 0.65rem' }}><Search size={15} color="var(--text-secondary)" /><input autoFocus value={taskContactSearch} onChange={(event) => setTaskContactSearch(event.target.value)} placeholder="Search by name or email" aria-label="Search leads and contacts" style={{ flex: 1, minWidth: 0, border: 0, outline: 0, background: 'transparent', color: 'var(--text-primary)' }} /></div>
            <div style={{ overflowY: 'auto', display: 'grid', gap: 5 }}><button type="button" onClick={() => { setNewTask({ ...newTask, contactId: '' }); setShowContactPicker(false); }} style={{ padding: '0.65rem 0.75rem', border: '1px solid var(--border-color)', borderRadius: 7, background: !newTask.contactId ? 'var(--accent-bg, rgba(79,70,229,.10))' : 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}>No related lead/contact</button>{taskContacts.filter((contact) => { const query = taskContactSearch.trim().toLowerCase(); return !query || [contact.name, contact.email].filter(Boolean).join(' ').toLowerCase().includes(query); }).map((contact) => <button type="button" key={contact.id} onClick={() => { setNewTask({ ...newTask, contactId: String(contact.id) }); setShowContactPicker(false); }} style={{ padding: '0.65rem 0.75rem', border: '1px solid var(--border-color)', borderRadius: 7, background: String(newTask.contactId) === String(contact.id) ? 'var(--accent-bg, rgba(79,70,229,.10))' : 'transparent', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}><span style={{ display: 'block', fontWeight: 600 }}>{contact.name || contact.email || `Contact #${contact.id}`}</span>{contact.email && contact.name && <span style={{ display: 'block', color: 'var(--text-secondary)', fontSize: '0.78rem', marginTop: 2 }}>{contact.email}</span>}</button>)}</div>
          </div>
        </div>
      )}

      {selectedTask && createPortal(
        <div
          onClick={(e) => { if (e.target === e.currentTarget) closeTaskDetails(); }}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.62)',
            backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1000, padding: '1rem',
          }}
        >
          <div
            className={isGeneric ? 'generic-task-details-dialog' : undefined}
            role="dialog"
            aria-modal="true"
            aria-label="Task details"
            style={{
              background: 'var(--bg-color, #f5f0e8)',
              color: 'var(--text-primary)',
              width: '100%',
              maxWidth: 620,
              maxHeight: 'min(92dvh, calc(100dvh - 2rem))',
              boxSizing: 'border-box',
              overflow: isGeneric ? 'hidden' : undefined,
              overflowY: isGeneric ? undefined : 'auto',
              overflowX: 'hidden',
              scrollbarGutter: isGeneric ? 'auto' : undefined,
              padding: isGeneric ? 0 : '1.5rem',
              borderRadius: 16,
              boxShadow: '0 24px 64px rgba(0,0,0,0.3)',
              display: 'flex',
              flexDirection: 'column',
              gap: isGeneric ? 0 : '1rem',
            }}
          >
            <div
              className={isGeneric ? 'generic-task-details-header' : undefined}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: '1rem',
                ...(isGeneric ? {
                  flex: '0 0 auto',
                  padding: '1.5rem 1.5rem 1rem',
                  borderBottom: '1px solid var(--border-color)',
                  background: 'var(--bg-color, #f5f0e8)',
                } : {}),
              }}
            >
              <div style={{ flex: 1 }}>
                <p style={{ margin: '0 0 0.25rem', color: 'var(--text-secondary)', fontSize: '0.78rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Task details</p>
                {editingTask ? (
                  <input
                    value={editTask.title}
                    onChange={(e) => setEditTask({ ...editTask, title: e.target.value })}
                    style={{ ...modalInputStyle, fontSize: '1.05rem', fontWeight: 700 }}
                  />
                ) : (
                  <h2 style={{ margin: 0, fontSize: '1.25rem' }}>{selectedTask.title}</h2>
                )}
              </div>
              <button
                type="button"
                onClick={closeTaskDetails}
                aria-label="Close"
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center', borderRadius: 6 }}
              >
                <X size={18} />
              </button>
            </div>

            <div
              className={isGeneric ? 'generic-task-details-body' : undefined}
              style={isGeneric ? {
                flex: '1 1 auto',
                minHeight: 0,
                width: '100%',
                maxWidth: '100%',
                boxSizing: 'border-box',
                overflowX: 'hidden',
                overflowY: 'auto',
                scrollbarWidth: 'none',
                scrollbarGutter: 'auto',
                msOverflowStyle: 'none',
                padding: '1rem 1.5rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '1rem',
                overscrollBehavior: 'contain',
              } : { display: 'contents' }}
            >
            {editingTask ? (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    Status
                    <select value={editTask.status} onChange={(e) => setEditTask({ ...editTask, status: e.target.value })} style={modalInputStyle}>
                      {statusOptions.map((status) => <option key={status} value={status}>{status}</option>)}
                    </select>
                  </label>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    Priority
                    <select value={editTask.priority} onChange={(e) => setEditTask({ ...editTask, priority: e.target.value })} style={modalInputStyle}>
                      <option value="Critical">Critical</option>
                      <option value="High">High</option>
                      <option value="Medium">Medium</option>
                      <option value="Low">Low</option>
                    </select>
                  </label>
                </div>
                {/* Type + Outcome — Outcome stays disabled until the task is a
                    Meeting / Site Visit, matching the create form. Logging the
                    outcome here is what moves a client off the Lead Reports
                    "visited but did not book" recovery queue. */}
                <div style={{ display: 'grid', gridTemplateColumns: isGeneric ? '1fr' : '1fr 1fr', gap: '0.75rem' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    {isGeneric ? 'Task type' : 'Type'}
                    <select value={editTask.type} onChange={(e) => setEditTask({ ...editTask, type: e.target.value })} style={modalInputStyle}>
                      <option value="">{isGeneric ? 'Select task' : 'General task'}</option>
                      {TASK_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                  {!isGeneric && <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    Outcome
                    <select
                      value={editTask.outcome}
                      disabled={!VISIT_TYPES.includes(editTask.type)}
                      onChange={(e) => setEditTask({ ...editTask, outcome: e.target.value })}
                      style={modalInputStyle}
                    >
                      {TASK_OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </label>}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: isTravel ? '1fr 1fr' : '1fr', gap: '0.75rem' }}>
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    Due date
                    <input type="datetime-local" value={editTask.dueDate} onChange={(e) => setEditTask({ ...editTask, dueDate: e.target.value })} style={modalInputStyle} />
                  </label>
                  {(isTravel || (isGeneric && canAssignGenericTasks)) && (
                    <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                      Reassign to
                      <select value={editTask.assignedToId} onChange={(e) => setEditTask({ ...editTask, assignedToId: e.target.value })} style={modalInputStyle}>
                        <option value="">Unassigned</option>
                        {assignableStaff.map((s) => {
                          const brands = accessibleSubBrands(s);
                          const scope = brands.length && brands.length < 4 ? ` (${brands.map(subBrandShortLabel).join('/')})` : '';
                          return <option key={s.id} value={s.id}>{s.name}{scope}</option>;
                        })}
                      </select>
                    </label>
                  )}
                </div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                  Description
                  <textarea
                    rows="7"
                    value={editTask.description}
                    onChange={(e) => setEditTask({ ...editTask, description: e.target.value })}
                    style={{ ...modalInputStyle, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.45 }}
                  />
                </label>
                {!isGeneric && <label style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                  Resolution note
                  <textarea
                    rows="4"
                    value={editTask.resolutionNote}
                    onChange={(e) => setEditTask({ ...editTask, resolutionNote: e.target.value })}
                    placeholder="Visible after the task is resolved"
                    style={{ ...modalInputStyle, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.45 }}
                  />
                </label>}
              </>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                  <PriorityBadge priority={selectedTask.priority} />
                  <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.72rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>{selectedTask.status}</span>
                  {isGeneric && selectedTask.type && <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.72rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>{selectedTask.type}</span>}
                  {isGeneric && selectedTask.outcome && <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.72rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)' }}>{TASK_OUTCOMES.find((item) => item.value === selectedTask.outcome)?.label || selectedTask.outcome}</span>}
                  <span style={{ padding: '0.2rem 0.6rem', borderRadius: 999, fontSize: '0.72rem', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <UserRound size={12} /> {assigneeName(selectedTask)}
                  </span>
                </div>
                {isTravel && canResolveTask(selectedTask) && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }} aria-label="Task status">
                    {TRAVEL_STATUS_OPTIONS.map((status) => {
                      const active = selectedTask.status === status;
                      return (
                        <button
                          key={status}
                          type="button"
                          onClick={() => updateTaskStatus(selectedTask, status)}
                          disabled={active}
                          aria-pressed={active}
                          style={{
                            padding: '0.45rem 0.75rem',
                            borderRadius: 6,
                            border: active ? '1px solid var(--primary-color, var(--accent-color))' : '1px solid var(--border-color)',
                            background: active ? 'var(--primary-color, var(--accent-color))' : 'var(--surface-color)',
                            color: active ? 'var(--accent-text, #fff)' : 'var(--text-primary)',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            cursor: active ? 'default' : 'pointer',
                          }}
                        >
                          {status}
                        </button>
                      );
                    })}
                  </div>
                )}
                {selectedTask.dueDate && (
                  <p style={{ margin: 0, color: isOverdue(selectedTask) ? '#ef4444' : 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Clock size={14} /> {new Date(selectedTask.dueDate).toLocaleString()}
                  </p>
                )}
                {selectedTask.contact && (
                  <p style={{ margin: 0, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                    <Search size={14} /> {selectedTask.contact.name}{selectedTask.contact.email ? ` - ${selectedTask.contact.email}` : ''}
                  </p>
                )}
                {(() => {
                  const description = decodeNotes(selectedTask.notes).description;
                  const extensionDetails = parseExtensionTaskDescription(description);
                  if (!extensionDetails) {
                    return <section style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                      <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Description</h3>
                      <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.55, color: 'var(--text-primary)' }}>
                        {description || 'No description added.'}
                      </p>
                    </section>;
                  }
                  return <section style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem', display: 'grid', gap: '0.75rem' }}>
                    <div style={{ display: 'flex', gap: '0.7rem', alignItems: 'flex-start' }}>
                      <span style={{ display: 'grid', placeItems: 'center', flex: '0 0 34px', width: 34, height: 34, borderRadius: 8, background: 'color-mix(in srgb, var(--primary-color, var(--accent-color)) 10%, transparent)', color: 'var(--primary-color, var(--accent-color))' }}><Mail size={17} /></span>
                      <div style={{ minWidth: 0 }}><h3 style={{ margin: '0 0 0.25rem', fontSize: '0.95rem' }}>Email summary</h3><p style={{ margin: 0, lineHeight: 1.5, color: 'var(--text-primary)' }}>{extensionDetails.summary}</p></div>
                    </div>
                    <div style={{ padding: '0.7rem 0.8rem', borderRadius: 10, background: 'rgba(16,185,129,.1)', color: 'var(--text-primary)' }}><strong style={{ display: 'block', marginBottom: '0.2rem', color: '#047857' }}>Suggested follow-up</strong><span style={{ lineHeight: 1.5 }}>{extensionDetails.followUp}</span></div>
                    <details><summary style={{ cursor: 'pointer', color: 'var(--text-primary)', fontWeight: 600 }}>View original task description</summary><p style={{ margin: '0.6rem 0 0', whiteSpace: 'pre-wrap', lineHeight: 1.5, color: 'var(--text-secondary)' }}>{description.replace(/\s*\|\s*Stage:.*$/s, '')}</p></details>
                  </section>;
                })()}
                {isGeneric && selectedTask.status === 'Completed' ? (
                  <section style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                    <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Resolved message</h3>
                    <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.55, color: 'var(--text-secondary)' }}>
                      {decodeNotes(selectedTask.notes).resolutionNote || 'Task resolved.'}
                    </p>
                  </section>
                ) : decodeNotes(selectedTask.notes).resolutionNote && (
                  <section style={{ borderTop: '1px solid var(--border-color)', paddingTop: '1rem' }}>
                    <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.95rem' }}>Resolution note</h3>
                    <p style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.55, color: 'var(--text-secondary)' }}>
                      {decodeNotes(selectedTask.notes).resolutionNote}
                    </p>
                  </section>
                )}
              </>
            )}
            </div>

            <div
              className={isGeneric ? 'generic-task-details-footer' : undefined}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap',
                paddingTop: isGeneric ? undefined : '0.25rem',
                ...(isGeneric ? {
                  flex: '0 0 auto',
                  padding: '1rem 1.5rem 1.25rem',
                  borderTop: '1px solid var(--border-color)',
                  background: 'var(--bg-color, #f5f0e8)',
                } : {}),
              }}
            >
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {canDeleteTasks && (
                  <button type="button" onClick={deleteTask} className="btn-secondary" style={{ color: '#ef4444', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Trash2 size={14} /> Delete
                  </button>
                )}
                {canResolveTask(selectedTask) && selectedTask.status !== 'Completed' && !editingTask && (
                  <button type="button" onClick={() => markComplete(selectedTask)} className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <CheckCircle2 size={14} /> Resolve
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {editingTask ? (
                  <>
                    <button type="button" onClick={() => setEditingTask(false)} className="btn-secondary">Cancel</button>
                    <button type="button" onClick={saveTaskChanges} className="btn-primary" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <Save size={14} /> Save
                    </button>
                  </>
                ) : canUpdateTasks && (!isGeneric || selectedTask.status !== 'Completed') ? (
                  <button type="button" onClick={() => setEditingTask(true)} className="btn-secondary" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Edit3 size={14} /> Edit
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Add Todo modal — matches the reference design */}
      {creating && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) closeCreate(); }}
          style={{
            position: 'fixed', inset: 0,
            background: isGeneric ? 'rgba(15, 23, 42, 0.55)' : 'var(--catalogue-modal-backdrop)',
            backdropFilter: 'blur(4px)', WebkitBackdropFilter: 'blur(4px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1000, padding: '1rem',
          }}
        >
          <form
            onSubmit={createTask}
            style={{
              background: 'var(--bg-color, #f5f0e8)',
              color: 'var(--text-primary)',
              width: '100%',
              maxWidth: 500,
              maxHeight: '92vh',
              overflowY: 'auto',
              padding: '1.5rem',
              borderRadius: 16,
              boxShadow: '0 24px 64px rgba(0,0,0,0.3)',
              display: 'flex',
              flexDirection: 'column',
              gap: '1rem',
            }}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>{isGeneric ? 'Create Task' : 'Add Todo'}</h2>
              <button
                type="button"
                onClick={closeCreate}
                aria-label="Close"
                className="task-create-close"
              >
                <X size={18} />
              </button>
            </div>

            {/* Task Name */}
            {isGeneric && (
              <label
                htmlFor="task-title-input"
                style={{
                  marginBottom: "-0.65rem",
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  color: "var(--text-secondary)",
                }}
              >
                Task Name <span style={{ color: '#dc2626' }}>*</span>
              </label>
            )}
            <input
              id="task-title-input"
              type="text"
              required
              placeholder={isGeneric ? "Task Name *" : "Task Name"}
              value={newTask.title}
              onChange={e => { setNewTask({ ...newTask, title: e.target.value }); if (isGeneric) setTaskNameError(''); }}
              onBlur={e => {
                if (isGeneric) setTaskNameError(!e.target.value.trim() ? 'Task name is required.' : !/^[A-Za-z ]+$/.test(e.target.value.trim()) ? 'Task name can contain only letters and spaces.' : '');
              }}
              style={{
                width: '100%', boxSizing: 'border-box',
                padding: '0.65rem 0.9rem', fontSize: '0.95rem', fontWeight: 500,
                background: 'var(--surface-color, #fff)',
                border: '1px solid var(--border-color, rgba(0,0,0,0.12))',
                borderRadius: 8, color: 'var(--text-primary)', outline: 'none',
              }}
            />
            {isGeneric && taskNameError && <div role="alert" style={{ color: '#dc2626', fontSize: '0.8rem' }}>{taskNameError}</div>}

            {isTravel && taskContext?.contactId && (
              <div
                style={{
                  display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))',
                  gap: '0.65rem', padding: '0.75rem', borderRadius: 8,
                  background: 'rgba(59,130,246,0.07)', border: '1px solid rgba(59,130,246,0.22)',
                }}
                aria-label="Related task context"
              >
                <div>
                  <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Related customer</div>
                  <div style={{ marginTop: 3, fontSize: '0.85rem', fontWeight: 600 }}>{taskContext.contactName} <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>(#{taskContext.contactId})</span></div>
                </div>
                {taskContext.diagnosticId && (
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Related diagnostic</div>
                    <div style={{ marginTop: 3, fontSize: '0.85rem', fontWeight: 600 }}>#{taskContext.diagnosticId}</div>
                  </div>
                )}
              </div>
            )}

            {/* Status + Priority — two equal columns, label left of select */}
            <div style={{ display: 'grid', gridTemplateColumns: isGeneric ? '1fr' : '1fr 1fr', gap: '0.75rem' }}>
              {/* Status */}
              <div style={{ display: 'flex', flexDirection: isGeneric ? 'column' : 'row', alignItems: isGeneric ? 'stretch' : 'center', gap: '0.4rem', minWidth: 0 }}>
                {!isGeneric && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, color: 'var(--text-secondary)' }}>
                  <circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="3" />
                </svg>}
                <span style={{ fontSize: '0.78rem', fontWeight: isGeneric ? 600 : undefined, color: 'var(--text-secondary)', flexShrink: 0, whiteSpace: 'nowrap' }}>Status{isGeneric ? '' : ':'}</span>
                <select
                  id="task-status-select"
                  value={newTask.status}
                  onChange={e => setNewTask({ ...newTask, status: e.target.value })}
                  style={{
                    flex: 1, minWidth: 0, padding: '0.38rem 0.5rem',
                    fontSize: '0.82rem', fontWeight: 600, borderRadius: 7,
                    background: newTask.status === 'Pending'
                      ? (isGeneric ? 'rgba(109,40,217,0.14)' : 'var(--text-primary, #1a1a2e)')
                      : newTask.status === 'Completed'
                        ? 'rgba(34,197,94,0.12)'
                        : 'rgba(59,130,246,0.12)',
                    color: newTask.status === 'Pending'
                      ? (isGeneric ? '#6d28d9' : 'var(--bg-color, #fff)')
                      : newTask.status === 'Completed'
                        ? '#16a34a'
                        : '#2563eb',
                    border: newTask.status === 'Pending' && isGeneric
                      ? '1px solid #a78bfa'
                      : '1px solid var(--border-color, rgba(0,0,0,0.15))',
                    outline: 'none', cursor: 'pointer',
                  }}
                >
                  {(isTravel ? TRAVEL_STATUS_OPTIONS : ['Pending', 'Completed', 'In Progress']).map((status) => (
                    <option key={status} value={status}>{status}</option>
                  ))}
                </select>
              </div>

              {/* Priority */}
              <div style={{ display: 'flex', flexDirection: isGeneric ? 'column' : 'row', alignItems: isGeneric ? 'stretch' : 'center', gap: '0.4rem', minWidth: 0 }}>
                {!isGeneric && <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, color: 'var(--text-secondary)' }}>
                  <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><line x1="4" y1="22" x2="4" y2="15" />
                </svg>}
                <span style={{ fontSize: '0.78rem', fontWeight: isGeneric ? 600 : undefined, color: 'var(--text-secondary)', flexShrink: 0, whiteSpace: 'nowrap' }}>Priority{isGeneric && <> <span style={{ color: '#dc2626' }}>*</span></>}{isGeneric ? '' : ':'}</span>
                <select
                  id="task-priority-select"
                  required={isGeneric}
                  value={newTask.priority}
                  onChange={e => setNewTask({ ...newTask, priority: e.target.value })}
                  style={{
                    flex: 1, minWidth: 0, padding: '0.38rem 0.5rem',
                    fontSize: '0.82rem', fontWeight: 600, borderRadius: 7,
                    background: 'transparent',
                    color: priorityColor,
                    border: `1px solid ${priorityColor}66`,
                    outline: 'none', cursor: 'pointer',
                  }}
                >
                  <option value="">Select Priority</option>
                  <option value="Critical">Critical</option>
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>
            </div>

            {/* Type + Outcome. Type is what promotes a task into the Lead
                Reports meetings-and-site-visits queue; Outcome is only offered
                once the task is a Meeting / Site Visit, since it means nothing
                on a plain to-do. Both optional — blank keeps the old shape. */}
            <div style={{ display: 'grid', gridTemplateColumns: isGeneric ? '1fr' : '1fr 1fr', gap: '0.75rem' }}>
              <div style={{ display: 'flex', flexDirection: isGeneric ? 'column' : 'row', alignItems: isGeneric ? 'stretch' : 'center', gap: '0.4rem', minWidth: 0 }}>
                <span style={{ fontSize: '0.78rem', fontWeight: isGeneric ? 600 : undefined, color: 'var(--text-secondary)', flexShrink: 0, whiteSpace: 'nowrap' }}>{isGeneric ? 'Task type' : 'Type'}{isGeneric && <> <span style={{ color: '#dc2626' }}>*</span></>}{isGeneric ? '' : ':'}</span>
                <select
                  id="task-type-select"
                  aria-label="Task type"
                  required={isGeneric}
                  value={newTask.type}
                  onChange={e => setNewTask({ ...newTask, type: e.target.value })}
                  style={{
                    flex: 1, minWidth: 0, padding: '0.38rem 0.5rem', fontSize: '0.82rem',
                    borderRadius: 7, background: 'transparent', color: 'var(--text-primary)',
                    border: '1px solid var(--border-color, rgba(0,0,0,0.15))', outline: 'none', cursor: 'pointer',
                  }}
                >
                  <option value="">{isGeneric ? 'Select task' : 'General task'}</option>
                  {TASK_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>

              {!isGeneric && <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', minWidth: 0 }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', flexShrink: 0, whiteSpace: 'nowrap' }}>Outcome:</span>
                <select
                  id="task-outcome-select"
                  aria-label="Visit outcome"
                  value={newTask.outcome}
                  disabled={!VISIT_TYPES.includes(newTask.type)}
                  onChange={e => setNewTask({ ...newTask, outcome: e.target.value })}
                  style={{
                    flex: 1, minWidth: 0, padding: '0.38rem 0.5rem', fontSize: '0.82rem',
                    borderRadius: 7, background: 'transparent',
                    color: VISIT_TYPES.includes(newTask.type) ? 'var(--text-primary)' : 'var(--text-secondary)',
                    border: '1px solid var(--border-color, rgba(0,0,0,0.15))', outline: 'none',
                    cursor: VISIT_TYPES.includes(newTask.type) ? 'pointer' : 'not-allowed',
                  }}
                >
                  {TASK_OUTCOMES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </div>}
            </div>

            {/* Due At + Completed At — stacked label above input, two columns */}
            {isGeneric && (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '0.75rem' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: 0, fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  <span>Due date <span style={{ color: '#dc2626' }}>*</span></span>
                  <input type="date" required value={newTask.dueDate?.split('T')[0] || ''} onChange={e => setNewTask({ ...newTask, dueDate: `${e.target.value}T${newTask.dueDate?.split('T')[1] || '00:00'}` })} style={{ width: '100%', boxSizing: 'border-box', padding: '0.42rem 0.6rem', fontSize: '0.8rem', border: '1px solid var(--border-color, rgba(0,0,0,0.15))', borderRadius: 7, background: 'var(--surface-color, #fff)', color: 'var(--text-primary)', outline: 'none' }} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: 0, fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  <span>Due time <span style={{ color: '#dc2626' }}>*</span></span>
                  <input type="time" required value={newTask.dueDate?.split('T')[1] || ''} onChange={e => setNewTask({ ...newTask, dueDate: `${newTask.dueDate?.split('T')[0] || ''}T${e.target.value}` })} style={{ width: '100%', boxSizing: 'border-box', padding: '0.42rem 0.6rem', fontSize: '0.8rem', border: '1px solid var(--border-color, rgba(0,0,0,0.15))', borderRadius: 7, background: 'var(--surface-color, #fff)', color: 'var(--text-primary)', outline: 'none' }} />
                </label>
              </div>
            )}
            {!isGeneric && <div style={{ display: 'grid', gridTemplateColumns: isGeneric || isTravel ? '1fr' : '1fr 1fr', gap: '0.75rem' }}>
              {/* Due At */}
              {!isGeneric && <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: 0 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                  <Calendar size={12} style={{ flexShrink: 0 }} />
                  Due At:
                </label>
                <input
                  type="datetime-local"
                  value={newTask.dueDate}
                  onChange={e => setNewTask({ ...newTask, dueDate: e.target.value })}
                  aria-describedby={isPastDate(newTask.dueDate) ? 'task-duedate-warning' : undefined}
                  style={{
                    width: '100%', boxSizing: 'border-box',
                    padding: '0.42rem 0.6rem', fontSize: '0.8rem',
                    border: isPastDate(newTask.dueDate)
                      ? '1px solid #f59e0b'
                      : '1px solid var(--border-color, rgba(0,0,0,0.15))',
                    borderRadius: 7,
                    background: 'var(--surface-color, #fff)',
                    color: 'var(--text-primary)',
                    outline: 'none',
                  }}
                />
              </div>}

              {!isTravel && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', minWidth: 0 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                    <Calendar size={12} style={{ flexShrink: 0 }} />
                    Completed At:
                  </label>
                  <input
                    type="datetime-local"
                    value={newTask.completedAt}
                    onChange={e => setNewTask({ ...newTask, completedAt: e.target.value })}
                    style={{
                      width: '100%', boxSizing: 'border-box',
                      padding: '0.42rem 0.6rem', fontSize: '0.8rem',
                      border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
                      borderRadius: 7,
                      background: 'var(--surface-color, #fff)',
                      color: 'var(--text-primary)',
                      outline: 'none',
                    }}
                  />
                </div>
              )}
            </div>}

            {!isGeneric && isPastDate(newTask.dueDate) && (
              <p
                id="task-duedate-warning"
                data-testid="task-past-date-warning"
                style={{ margin: '-0.25rem 0 0', fontSize: '0.75rem', color: '#f59e0b', display: 'flex', alignItems: 'center', gap: '0.35rem' }}
              >
                <AlertTriangle size={12} /> This task will be created already overdue.
              </p>
            )}

            {/* Assignees — label + full-width select */}
            {(!isGeneric || canAssignGenericTasks || canCreateGenericTaskForSelf) && <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', fontWeight: isGeneric ? 600 : undefined, color: 'var(--text-secondary)' }}>
                {!isGeneric && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" />
                </svg>}
                Assignees{isGeneric ? '' : ':'} {isGeneric && <span style={{ color: '#dc2626' }}>*</span>}
              </label>
              <select
                value={newTask.assignedToId}
                required={isGeneric}
                onChange={e => setNewTask({ ...newTask, assignedToId: e.target.value })}
                style={{
                  width: '100%', boxSizing: 'border-box',
                  padding: '0.5rem 0.75rem', fontSize: '0.875rem',
                  border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
                  borderRadius: 8,
                  background: 'var(--surface-color, #fff)',
                  color: 'var(--text-primary)',
                  outline: 'none', cursor: 'pointer',
                }}
              >
                <option value="">{isGeneric ? 'Select assignee' : 'Select Assignees'}</option>
                {assignableStaff.map(s => {
                  const brands = accessibleSubBrands(s);
                  const scope = isTravel && brands.length && brands.length < 4
                    ? ` · ${brands.map(subBrandShortLabel).join('/')}`
                    : '';
                  return <option key={s.id} value={s.id}>{s.name}{scope}</option>;
                })}
              </select>
            </div>}

            {/* Tags — only on wellness tenants; mirrors the BulkTagModal pattern exactly:
                dropdown button → TagPickerPopover → chip strip below */}
            {isGeneric && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                <label htmlFor="task-contact-select" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  Related lead/contact
                </label>
                <select
                  id="task-contact-select"
                  value={newTask.contactId}
                  onChange={e => setNewTask({ ...newTask, contactId: e.target.value })}
                  style={{
                    display: 'block', width: '100%', boxSizing: 'border-box',
                    padding: '0.5rem 0.75rem', fontSize: '0.875rem',
                    border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
                    borderRadius: 8,
                    background: 'var(--surface-color, #fff)',
                    color: 'var(--text-primary)',
                    outline: 'none', cursor: 'pointer',
                  }}
                >
                  <option value="">No related lead/contact</option>
                  {taskContacts.map((contact) => (
                    <option key={contact.id} value={contact.id}>
                      {contact.name || contact.email || `Contact #${contact.id}`}{contact.email && contact.name ? ` — ${contact.email}` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {isTravel && (
              <div
                style={{
                  border: '1px solid var(--border-color)',
                  borderRadius: 8,
                  padding: '0.75rem',
                  background: 'var(--surface-color)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.55rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: '0.85rem' }}>Assignment notifications</strong>
                  <span style={{ fontSize: '0.75rem', color: travelNotifyIssues.length ? '#f97316' : '#16a34a', fontWeight: 700 }}>
                    {travelNotifyIssues.length ? 'Needs attention' : 'Ready to notify'}
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 190px), 1fr))', gap: '0.5rem' }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: travelNotifyReady.email ? '#16a34a' : '#f97316' }}>
                    <Mail size={14} /> Email {travelNotifyReady.email ? 'will be sent' : 'not ready'}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: travelNotifyReady.whatsapp ? '#16a34a' : '#f97316' }}>
                    <MessageCircle size={14} /> WhatsApp {travelNotifyReady.whatsapp ? 'will be queued' : 'not ready'}
                  </span>
                </div>
                {travelNotifyIssues.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: '1rem', color: 'var(--text-secondary)', fontSize: '0.76rem', lineHeight: 1.45 }}>
                    {travelNotifyIssues.map((issue) => <li key={issue}>{issue}</li>)}
                  </ul>
                )}
              </div>
            )}

            {isWellness && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                <span style={{ ...filterLabelStyle, fontSize: '0.78rem' }}>Tags:</span>
                <div ref={tagAnchorRef} style={{ position: 'relative' }}>
                  {/* Dropdown trigger — same shape as BulkTagModal's tag select button */}
                  <button
                    type="button"
                    onClick={() => setShowTagPicker((v) => !v)}
                    aria-haspopup="dialog"
                    aria-expanded={showTagPicker}
                    style={{
                      ...modalInputStyle,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      cursor: 'pointer',
                      textAlign: 'left',
                      minHeight: 40,
                      borderRadius: 8,
                    }}
                  >
                    <span style={{ flex: 1, color: newTask.tagIds.length ? 'var(--text-primary)' : 'var(--text-secondary)', fontSize: '0.875rem' }}>
                      {newTask.tagIds.length ? `${newTask.tagIds.length} tag(s) selected` : 'Select tags…'}
                    </span>
                    <ChevronDown size={14} color="var(--text-secondary)" />
                  </button>

                  {/* Popover — same TagPickerPopover used in patients */}
                  {showTagPicker && (
                    <TagPickerPopover
                      allTags={allTags}
                      onPick={(tag) => {
                        if (!newTask.tagIds.includes(tag.id)) {
                          setNewTask((prev) => ({ ...prev, tagIds: [...prev.tagIds, tag.id] }));
                        } else {
                          setNewTask((prev) => ({ ...prev, tagIds: prev.tagIds.filter((id) => id !== tag.id) }));
                        }
                      }}
                      onCreate={handleTagCreate}
                      onClose={() => setShowTagPicker(false)}
                      showCreate
                      title="Pick tags"
                    />
                  )}
                </div>

                {/* Chip strip below the dropdown — same as BulkTagModal's selected tag chips */}
                {selectedTags.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.25rem' }}>
                    {selectedTags.map((t) => (
                      <span key={t.id} style={tagChipStyle(tagColour(t))}>
                        {t.name}
                        <button
                          type="button"
                          onClick={() => removeTag(t.id)}
                          aria-label={`Remove ${t.name}`}
                          style={chipRemoveStyle}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Description */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', fontWeight: isGeneric ? 600 : undefined, color: 'var(--text-secondary)' }}>
                {!isGeneric && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                  <line x1="16" y1="13" x2="8" y2="13" />
                  <line x1="16" y1="17" x2="8" y2="17" />
                </svg>}
                Description{isGeneric ? '' : ':'}
              </label>
              <textarea
                rows="4"
                placeholder="Write description or notes here..."
                value={newTask.description}
                onChange={e => setNewTask({ ...newTask, description: e.target.value })}
                style={{
                  width: '100%', boxSizing: 'border-box', resize: 'vertical',
                  padding: '0.6rem 0.75rem', fontSize: '0.875rem',
                  border: '1px solid var(--border-color, rgba(0,0,0,0.15))',
                  borderRadius: 8,
                  background: 'var(--surface-color, #fff)',
                  color: 'var(--text-primary)',
                  outline: 'none', fontFamily: 'inherit',
                }}
              />
            </div>

            {/* Footer */}
            <div style={{ display: 'flex', justifyContent: isGeneric ? 'space-between' : 'flex-end', paddingTop: '0.25rem', gap: '0.75rem' }}>
              {isGeneric && <button type="button" className="btn-secondary" onClick={clearCreateDraft}>Clear draft</button>}
              <button
                id="assign-task-btn"
                type="submit"
                style={{
                  padding: '0.6rem 2.25rem', borderRadius: 8, fontWeight: 600, fontSize: '0.9rem',
                  background: 'var(--text-primary, #1a1a2e)', color: 'var(--bg-color, #fff)',
                  border: 'none', cursor: 'pointer', letterSpacing: '0.01em',
                }}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      <style>{`
        .tasks-page { container-type: inline-size; }
        body[data-vertical="generic"] .tasks-page .tasks-active-queue-list .tasks-empty-queue-message {
          font-size: 1.25rem !important;
          font-weight: 600 !important;
        }
        /* #480 / #893: with the form moved to a drawer the main grid is now a single column.
           Keep the mobile padding adjustment in place so the page still breathes on narrow
           viewports; the drawer itself is full-width on mobile via maxWidth: 520 + width: 100%. */
        @media (max-width: 768px) {
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.tasks-page) { overflow-y: auto !important; overflow-x: hidden !important; }
          body[data-vertical="generic"] .tasks-page { height: auto; min-height: 100%; overflow: visible; }
          body[data-vertical="generic"] .tasks-content-stack { flex: 0 0 auto; }
          .tasks-page { padding: 1rem !important; }
          .tasks-page :is(.card, .tasks-active-queue-card--generic) { padding: 1.25rem !important; }
          .tasks-page h3 { white-space: normal !important; }
          .tasks-page > header { flex-direction: column; align-items: stretch !important; gap: 1rem !important; }
          .tasks-page > header > div:last-child { width: 100%; justify-content: flex-start; }
          .tasks-page > header > div:last-child > button { flex: 1 1 auto; min-width: 0; }
          .tasks-filterbar { align-items: stretch; }
          .tasks-filterbar .input-field { flex: 1 1 10rem; min-width: min(100%, 10rem); }
          .tasks-queue-item { flex-direction: column !important; align-items: stretch !important; gap: 0.85rem !important; }
          .tasks-queue-item__main { width: 100%; }
          .tasks-queue-item__actions { width: 100%; margin-left: 0 !important; justify-content: flex-end; }
          .tasks-queue-item__title { overflow-wrap: anywhere; }
          .tasks-queue-item__meta { overflow-wrap: anywhere; }
          body[data-vertical="generic"] .tasks-active-queue-card { height: clamp(320px, calc(100dvh - 18rem), 560px); }
          .task-rules-modal .task-rule-mapping-grid { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto !important; }
        }
        @media (min-width: 769px) and (max-width: 900px) {
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.tasks-page) { overflow-y: auto !important; overflow-x: hidden !important; }
          body[data-vertical="generic"] .tasks-page { height: auto; min-height: 100%; overflow: visible; padding: 1.25rem !important; }
          body[data-vertical="generic"] .tasks-content-stack { flex: 0 0 auto; }
          .tasks-page > header { flex-direction: column; align-items: stretch !important; gap: 1rem !important; }
          .tasks-page > header > div:last-child { width: 100%; justify-content: flex-start; }
          .tasks-page > header > div:last-child > button { flex: 1 1 auto; min-width: 0; }
          .tasks-summary-cards { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.65rem; }
          .tasks-summary-card { min-height: 100px; padding: 0.8rem; }
          .tasks-filterbar { align-items: stretch; }
          .tasks-filterbar__search { flex: 1 1 100%; max-width: none; }
          .tasks-filterbar .input-field { flex: 1 1 10rem; min-width: 0; }
          .tasks-queue-item { flex-direction: column !important; align-items: stretch !important; gap: 0.85rem !important; }
          .tasks-queue-item__main { width: 100%; }
          .tasks-queue-item__actions { width: 100%; margin-left: 0 !important; justify-content: flex-end; }
          .tasks-queue-item__title, .tasks-queue-item__meta { overflow-wrap: anywhere; }
          body[data-vertical="generic"] .tasks-active-queue-card { height: clamp(360px, calc(100dvh - 19rem), 600px); }
        }
        @media (max-width: 520px) {
          .tasks-page > header > div:last-child { display: grid; grid-template-columns: 1fr 1fr; }
          .tasks-page > header > div:last-child > button:last-child { grid-column: 1 / -1; }
          .tasks-filterbar .input-field { flex-basis: calc(50% - 0.3rem); min-width: 0; }
          .tasks-queue-item__actions { justify-content: stretch; }
          .tasks-queue-item__actions button { flex: 1 1 0; }
          .task-rules-modal .task-rule-mapping-grid { grid-template-columns: 1fr auto !important; }
          .task-rules-modal .task-rule-mapping-grid > span:nth-child(2) { grid-column: 1 / -1; }
          .task-rules-modal .task-rule-mapping-grid > select:nth-child(2) { grid-column: 1; }
        }
        @container (max-width: 720px) {
          .tasks-page > header { flex-direction: column; align-items: stretch !important; gap: 1rem !important; }
          .tasks-page > header > div:last-child { width: 100%; justify-content: flex-start; }
          .tasks-page > header > div:last-child > button { flex: 1 1 auto; min-width: 0; }
          .tasks-summary-cards { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.65rem; }
          .tasks-summary-card { min-height: 100px; padding: 0.8rem; }
          .tasks-filterbar { align-items: stretch; }
          .tasks-filterbar__search { flex: 1 1 100%; max-width: none; }
          .tasks-filterbar .input-field { flex: 1 1 10rem; min-width: 0; }
          .tasks-queue-item { flex-direction: column !important; align-items: stretch !important; gap: 0.85rem !important; }
          .tasks-queue-item__main { width: 100%; }
          .tasks-queue-item__actions { width: 100%; margin-left: 0 !important; justify-content: flex-end; }
          .tasks-queue-item__title, .tasks-queue-item__meta { overflow-wrap: anywhere; }
          body[data-vertical="generic"] .tasks-content-stack { flex: 0 0 auto; }
          body[data-vertical="generic"] .tasks-active-queue-card { height: clamp(360px, calc(100dvh - 19rem), 600px); }
        }
        @container (max-width: 560px) {
          .tasks-summary-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @container (max-width: 360px) {
          .tasks-summary-cards { grid-template-columns: 1fr; }
        }
        @media (max-height: 700px) {
          body[data-vertical="generic"] .app-main > main.generic-page-content:has(.tasks-page) { overflow-y: auto !important; overflow-x: hidden !important; }
          body[data-vertical="generic"] .tasks-page { height: auto; min-height: 100%; overflow-y: auto; }
          body[data-vertical="generic"] .tasks-content-stack { flex: 0 0 auto; }
          body[data-vertical="generic"] .tasks-active-queue-card { height: auto !important; min-height: 0; flex: 0 0 auto !important; }
          body[data-vertical="generic"] .tasks-active-queue-list { flex: 0 0 auto; max-height: clamp(220px, calc(100dvh - 23rem), 420px); }
        }
      `}</style>
    </div>
  );
}
