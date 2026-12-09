// Wave 2 Agent JJ — Leave Management page (Google Doc audit, 8 May 2026).
//
// Layout:
//   - Leave Policies and the signed-in user's balances
//   - Leave request form and request history with approval/cancellation actions
//
// Uses /api/leave/* endpoints. Cross-vertical (mounted under wellness sidebar
// at /wellness/leave; the page itself doesn't gate on tenant).
import { useEffect, useState, useContext } from 'react';
import {
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleCheck,
  Clock3,
  FileText,
  Hourglass,
  Layers,
  LayoutDashboard,
  List,
  RotateCcw,
  Send,
  XCircle,
} from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import { AuthContext } from '../../App';
import { usePermissions } from '../../hooks/usePermissions';
import { DateRangeFilter, resolveDateRange, EMPTY_DATE_FILTER } from '../../components/wellness/DateRangeFilter';
import LeavePolicyManager from '../../components/wellness/LeavePolicyManager';
import './Leave.css';

function fmtDate(s) {
  if (!s) return '—';
  return new Date(s).toLocaleDateString();
}

function statusChip(s) {
  const map = {
    PENDING: { label: 'Pending', className: 'leave-status--pending' },
    APPROVED: { label: 'Approved', className: 'leave-status--approved' },
    REJECTED: { label: 'Rejected', className: 'leave-status--rejected' },
    CANCELLED: { label: 'Cancelled', className: 'leave-status--cancelled' },
  };
  const m = map[s] || { label: s, className: 'leave-status--cancelled' };
  return (
    <span className={`leave-status ${m.className}`}>
      {m.label}
    </span>
  );
}

const LEAVE_TYPE_LABELS = { CASUAL: 'Casual', SICK: 'Sick', EARNED: 'Annual / Earned' };

function leaveTypeLabel(type, displayName) {
  return displayName || LEAVE_TYPE_LABELS[type] || type;
}

function balanceTitle(policy) {
  return policy.policyGroup?.name || policy.name;
}

function SectionHeading({ icon: Icon, title, description, action }) {
  return (
    <div className="leave-panel__heading">
      <span className="leave-panel__icon"><Icon size={21} aria-hidden="true" /></span>
      <div className="leave-panel__heading-copy">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action && <div className="leave-panel__heading-action">{action}</div>}
    </div>
  );
}

const EMPTY_FORM = { policyId: '', startDate: '', endDate: '', reason: '' };

export default function Leave() {
  const notify = useNotify();
  const { user } = useContext(AuthContext) || {};
  const { hasPermission, isOwner, isReady: permissionsReady } = usePermissions();
  const currentUserId = user?.userId ?? user?.id;
  const canManageLeave = isOwner || (permissionsReady && (
    hasPermission('leave', 'manage') || hasPermission('leave_policies', 'manage')
  ));
  const isManager = isOwner || (permissionsReady && (
    hasPermission('leave', 'read') || hasPermission('leave', 'manage')
  ));
  const canManagePolicies = canManageLeave;
  const [activeView, setActiveView] = useState('overview');

  const [policies, setPolicies] = useState([]);
  const [balances, setBalances] = useState([]);
  const [requests, setRequests] = useState([]);
  const [dateFilter, setDateFilter] = useState(EMPTY_DATE_FILTER);
  const [rangeStart, rangeEnd] = resolveDateRange(dateFilter);
  // Filter by leave start date — matches the natural mental model "show me
  // leaves that begin in this window."
  const visibleRequests = (rangeStart && rangeEnd)
    ? requests.filter((r) => {
        if (!r.startDate) return false;
        const ts = new Date(r.startDate).getTime();
        return ts >= rangeStart.getTime() && ts <= rangeEnd.getTime();
      })
    : requests;
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    Promise.all([
      fetchApi('/api/leave/policies').catch(() => []),
      fetchApi('/api/leave/balances/me').catch(() => []),
      fetchApi('/api/leave/requests').catch(() => []),
    ])
      .then(([pol, bal, req]) => {
        setPolicies(Array.isArray(pol) ? pol : []);
        setBalances(Array.isArray(bal) ? bal : []);
        setRequests(Array.isArray(req) ? req : []);
      })
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  const onSubmit = async (e) => {
    e.preventDefault();
    if (!form.policyId || !form.startDate || !form.endDate) {
      notify.error('Policy, start date, and end date are required');
      return;
    }
    setBusy(true);
    try {
      await fetchApi('/api/leave/requests', {
        method: 'POST',
        body: JSON.stringify({
          policyId: parseInt(form.policyId),
          startDate: form.startDate,
          endDate: form.endDate,
          reason: form.reason || null,
        }),
      });
      notify.success('Leave request submitted');
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      const msg = err && err.body && err.body.error;
      notify.error(msg || 'Submit failed');
    } finally {
      setBusy(false);
    }
  };

  const onApprove = async (id) => {
    const ok = await notify.confirm({
      title: 'Approve leave',
      message: 'Approve this leave request?',
      confirmText: 'Approve',
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/leave/requests/${id}/approve`, { method: 'POST', body: JSON.stringify({}) });
      notify.success('Approved');
      load();
    } catch (err) {
      notify.error((err && err.body && err.body.error) || 'Approve failed');
    }
  };

  const onReject = async (id) => {
    const input = await notify.prompt({
      title: 'Reject leave',
      message: 'Reason for rejection?',
      confirmText: 'Reject',
    });
    if (input === null) return;
    const notes = input || '';
    try {
      await fetchApi(`/api/leave/requests/${id}/reject`, { method: 'POST', body: JSON.stringify({ notes }) });
      notify.success('Rejected');
      load();
    } catch (err) {
      notify.error((err && err.body && err.body.error) || 'Reject failed');
    }
  };

  const onCancel = async (id) => {
    const ok = await notify.confirm({
      title: 'Cancel leave',
      message: 'Cancel this leave request?',
      confirmText: 'Cancel leave',
      destructive: true,
    });
    if (!ok) return;
    try {
      await fetchApi(`/api/leave/requests/${id}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      notify.success('Cancelled');
      load();
    } catch (err) {
      notify.error((err && err.body && err.body.error) || 'Cancel failed');
    }
  };

  const canDecideRequest = (request) => {
    if (canManageLeave) return true;
    if (request.assignedApproverId != null) return Number(request.assignedApproverId) === Number(currentUserId);
    return false;
  };

  const requestViewTitle = isManager ? 'All Leave Requests' : 'My Leave Requests & Approvals';

  return (
    <div className="leave-page">
      <header className="leave-page__header">
        <span className="leave-page__header-icon"><CalendarDays size={30} aria-hidden="true" /></span>
        <div>
          <h1 className="leave-page__title">Leave Management</h1>
          <p className="leave-page__subtitle">Manage leave policies, track balances, and handle leave requests.</p>
        </div>
      </header>

      <nav className="leave-tabs" aria-label="Leave management views">
        <button type="button" className="leave-tabs__item" aria-current={activeView === 'overview' ? 'page' : undefined} aria-pressed={activeView === 'overview'} onClick={() => setActiveView('overview')}>
          <LayoutDashboard size={18} aria-hidden="true" /> Overview
        </button>
        <button type="button" className="leave-tabs__item" aria-current={activeView === 'policies' ? 'page' : undefined} aria-pressed={activeView === 'policies'} onClick={() => setActiveView('policies')}>
          <Layers size={18} aria-hidden="true" /> Leave Policies
        </button>
        <button type="button" className="leave-tabs__item" aria-current={activeView === 'requests' ? 'page' : undefined} aria-pressed={activeView === 'requests'} onClick={() => setActiveView('requests')}>
          <FileText size={18} aria-hidden="true" /> All Requests
        </button>
      </nav>

      {activeView === 'overview' && (
        <main aria-label="Leave overview">
          {canManagePolicies ? (
            <section className="leave-panel">
              <LeavePolicyManager canManage compact onSaved={load} onManage={() => setActiveView('policies')} />
            </section>
          ) : (
            <section className="leave-panel">
              <SectionHeading icon={Layers} title="Leave Policies" description="Policies assigned to you by your organization." />
              {policies.length === 0 ? (
                <div className="leave-empty-state"><strong>No policy is assigned yet.</strong> Contact your admin if you need a leave policy.</div>
              ) : (
                <div className="leave-policy-summary">
                  <div className="leave-policy-summary__top">
                    <div><h3>Existing leave policies</h3><p>Policies available for your leave requests.</p></div>
                    <span className="leave-policy-summary__count"><Layers size={14} aria-hidden="true" /> {policies.length} {policies.length === 1 ? 'Policy' : 'Policies'}</span>
                  </div>
                  <ul className="leave-policy-summary__list">
                    {policies.slice(0, 4).map((policy) => (
                      <li key={policy.id}><strong>{policy.policyGroup?.name || policy.name}</strong> · {leaveTypeLabel(policy.leaveType, policy.displayName)}: {policy.annualEntitlement} days/year</li>
                    ))}
                  </ul>
                  <button type="button" className="leave-policy-summary__link" onClick={() => setActiveView('policies')}>
                    View policy details <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="leave-panel">
            <SectionHeading icon={BarChart3} title="My Balances" description="Your current leave balance across assigned policies." />
            {loading ? (
              <div className="leave-loading" role="status">Loading balances…<div className="leave-loading__bar" /></div>
            ) : balances.length === 0 ? (
              <div className="leave-empty-state">
                <strong>{policies.length === 0 ? 'No policy is assigned yet.' : 'No balances to show yet.'}</strong>
                {policies.length === 0 ? 'Your admin can assign a leave policy to make balances and requests available.' : 'Your assigned leave balances will appear here.'}
              </div>
            ) : (
              <div className="leave-balance-grid">
                {balances.map(({ policy, balance }) => {
                  return (
                    <article key={policy.id} className="leave-balance-card" aria-label={`${balanceTitle(policy)} leave balance`}>
                      <div className="leave-balance-card__tiles">
                        <div className="leave-balance-card__metric leave-balance-card__metric--policy">
                          <CalendarDays size={25} aria-hidden="true" />
                          <div className="leave-balance-card__metric-copy">
                            <strong className="leave-balance-card__policy-name">{balanceTitle(policy)}</strong>
                            <span>{leaveTypeLabel(policy.leaveType, policy.displayName).toUpperCase()}</span>
                            <b>{balance.entitled} d / yr</b>
                          </div>
                        </div>
                        <div className="leave-balance-card__metric leave-balance-card__metric--available">
                          <CircleCheck size={25} aria-hidden="true" />
                          <div className="leave-balance-card__metric-copy"><span>Available</span><strong>{balance.available} d</strong></div>
                        </div>
                        <div className="leave-balance-card__metric leave-balance-card__metric--used">
                          <Clock3 size={25} aria-hidden="true" />
                          <div className="leave-balance-card__metric-copy"><span>Used</span><strong>{balance.used} d</strong></div>
                        </div>
                        <div className="leave-balance-card__metric leave-balance-card__metric--pending">
                          <Hourglass size={25} aria-hidden="true" />
                          <div className="leave-balance-card__metric-copy"><span>Pending</span><strong>{balance.pending} d</strong></div>
                        </div>
                        <div className="leave-balance-card__metric leave-balance-card__metric--entitled">
                          <CalendarDays size={25} aria-hidden="true" />
                          <div className="leave-balance-card__metric-copy"><span>Entitled</span><strong>{balance.entitled} d / yr</strong></div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section className="leave-panel">
            <SectionHeading icon={Send} title="Request Leave" description="Submit a leave request based on your available balance." />
            {policies.length === 0 && (
              <p className="leave-form__hint">No policy is assigned yet. You can request leave after an admin assigns a policy to you.</p>
            )}
            <form onSubmit={onSubmit}>
              <div className="leave-form-grid">
                <label className="leave-field">
                  <span className="leave-field__label">Policy <span className="leave-field__required" aria-hidden="true">*</span></span>
                  <select value={form.policyId} onChange={(event) => setForm({ ...form, policyId: event.target.value })} disabled={policies.length === 0} required aria-label="Leave policy" className="leave-select">
                    <option value="">— Select —</option>
                    {policies.map((policy) => (
                      <option key={policy.id} value={policy.id}>{policy.name} ({leaveTypeLabel(policy.leaveType, policy.displayName)})</option>
                    ))}
                  </select>
                </label>
                <label className="leave-field">
                  <span className="leave-field__label">Start date <span className="leave-field__required" aria-hidden="true">*</span></span>
                  <input type="date" value={form.startDate} onChange={(event) => setForm({ ...form, startDate: event.target.value })} required aria-label="Start date" className="leave-input" />
                </label>
                <label className="leave-field">
                  <span className="leave-field__label">End date <span className="leave-field__required" aria-hidden="true">*</span></span>
                  <input type="date" value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.target.value })} required aria-label="End date" className="leave-input" />
                </label>
              </div>
              <label className="leave-field leave-form__reason">
                Reason (optional)
                <textarea id="leave-reason" value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} rows={3} aria-label="Reason" placeholder="Add a short note for your approver…" className="leave-textarea" />
              </label>
              <div className="leave-form__footer">
                <button type="submit" disabled={busy || policies.length === 0} className="leave-button" aria-label="Submit leave request">
                  <Send size={16} aria-hidden="true" /> {busy ? 'Submitting…' : 'Submit Request'}
                </button>
                <button type="button" disabled={busy} onClick={() => setForm(EMPTY_FORM)} className="leave-button leave-button--secondary" aria-label="Clear leave request form">
                  <RotateCcw size={15} aria-hidden="true" /> Clear
                </button>
              </div>
            </form>
          </section>

          <section className="leave-panel leave-panel--requests-summary" aria-label="Recent leave requests">
            <button type="button" className="leave-request-summary" onClick={() => setActiveView('requests')}>
              <span className="leave-request-summary__icon"><List size={20} aria-hidden="true" /></span>
              <span className="leave-request-summary__copy">
                <strong>{requestViewTitle}</strong>
                <span>View and track leave requests.</span>
              </span>
              <span className="leave-request-summary__count">{requests.length} {requests.length === 1 ? 'request' : 'requests'}</span>
              <ChevronRight size={19} aria-hidden="true" />
            </button>
            {requests.length > 0 ? (
              <div className="leave-recent-list">
                {requests.slice(0, 3).map((request) => (
                  <div className="leave-recent-row" key={request.id}>
                    <div className="leave-recent-row__copy">
                      <strong>{request.policy?.name || `Leave request #${request.id}`}</strong>
                      <span>{fmtDate(request.startDate)} – {fmtDate(request.endDate)} · {request.days} {request.days === 1 ? 'day' : 'days'}</span>
                    </div>
                    {statusChip(request.status)}
                  </div>
                ))}
              </div>
            ) : (
              <div className="leave-empty-state">No requests yet.</div>
            )}
          </section>
        </main>
      )}

      {activeView === 'policies' && (
        <main aria-label="Leave policies">
          {canManagePolicies ? (
            <section className="leave-panel">
              <LeavePolicyManager canManage onSaved={load} />
            </section>
          ) : (
            <section className="leave-panel">
              <SectionHeading icon={Layers} title="Leave Policies" description="Leave allowances assigned to you by your organization." />
              {policies.length === 0 ? (
                <div className="leave-empty-state"><strong>No policy is assigned yet.</strong> Contact your admin if you need a leave policy.</div>
              ) : (
                <div className="leave-policy-grid">
                  {policies.map((policy) => (
                    <article className="leave-policy-card" key={policy.id}>
                      <h4>{policy.policyGroup?.name || policy.name}</h4>
                      <div className="leave-policy-card__meta">{leaveTypeLabel(policy.leaveType, policy.displayName)} · {policy.annualEntitlement} days/year</div>
                      {policy.carryForwardCap != null && <div className="leave-policy-card__approver">Carry-forward cap: {policy.carryForwardCap} days</div>}
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </main>
      )}

      {activeView === 'requests' && (
        <main aria-label="Leave requests">
          <section className="leave-panel">
            <div className="leave-request-list__header">
              <div>
                <h2>{requestViewTitle}</h2>
                <p>Review status and actions for each leave request.</p>
              </div>
              {requests.length > 0 && (
                <div className="leave-request-list__filters">
                  <DateRangeFilter value={dateFilter} onChange={setDateFilter} label="Filter by start date" />
                  {visibleRequests.length !== requests.length && <span className="leave-policy-card__meta">{visibleRequests.length} of {requests.length}</span>}
                </div>
              )}
            </div>
            {requests.length === 0 ? (
              <div className="leave-empty-state"><strong>No requests yet.</strong>Your leave requests and assigned approvals will appear here.</div>
            ) : visibleRequests.length === 0 ? (
              <div className="leave-empty-state">No requests in the selected date range.</div>
            ) : (
              <div className="leave-table-wrap">
                <table className="leave-table">
                  <thead>
                    <tr>
                      {isManager && <th>User</th>}
                      <th>Policy</th>
                      <th>Start</th>
                      <th>End</th>
                      <th>Days</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRequests.map((request) => (
                      <tr key={request.id}>
                        {isManager && <td>User #{request.userId}</td>}
                        <td>{request.policy?.name || `#${request.policyId}`}</td>
                        <td>{fmtDate(request.startDate)}</td>
                        <td>{fmtDate(request.endDate)}</td>
                        <td>{request.days}</td>
                        <td>{statusChip(request.status)}</td>
                        <td>
                          <div className="leave-table__actions">
                            {request.status === 'PENDING' && canDecideRequest(request) && (
                              <>
                                <button type="button" onClick={() => onApprove(request.id)} aria-label="Approve request" className="leave-action leave-action--approve">
                                  <CheckCircle2 size={14} aria-hidden="true" /> Approve
                                </button>
                                <button type="button" onClick={() => onReject(request.id)} aria-label="Reject request" className="leave-action leave-action--reject">
                                  <XCircle size={14} aria-hidden="true" /> Reject
                                </button>
                              </>
                            )}
                            {request.status === 'PENDING' && Number(request.userId) === Number(currentUserId) && (
                              <button type="button" onClick={() => onCancel(request.id)} aria-label="Cancel request" className="leave-action leave-action--cancel">Cancel</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </main>
      )}
    </div>
  );
}
