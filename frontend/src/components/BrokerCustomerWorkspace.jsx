import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Building2,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Mail,
  MapPin,
  Phone,
  Search,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import Inbox from '../pages/Inbox';
import CallifiedCallDialog from './CallifiedCallDialog';
import PageHeaderInfo from './PageHeaderInfo';
import CompactStatChip from './CompactStatChip';
import './TransportDriverWorkspace.css';

const BROKER_STEPS = [
  { key: 'READY_TO_SCHEDULE', label: 'Ready to schedule', action: 'Schedule visit' },
  { key: 'VISIT_SCHEDULED', label: 'Visit scheduled', action: 'Confirm visit', next: 'VISIT_CONFIRMED' },
  { key: 'VISIT_CONFIRMED', label: 'Visit confirmed', action: 'Send reminder', next: 'REMINDER_SENT' },
  { key: 'REMINDER_SENT', label: 'Reminder sent', action: null },
  { key: 'ATTENDED', label: 'Attended', action: 'Mark plot shown', next: 'PLOT_SHOWN' },
  { key: 'PLOT_SHOWN', label: 'Plot shown', action: 'Mark plot selected', next: 'PLOT_SELECTED' },
  { key: 'PLOT_SELECTED', label: 'Plot selected', action: null },
];

const SPECIAL_STEPS = {
  NO_SHOW: { key: 'NO_SHOW', label: 'No-show', action: 'Reschedule visit', next: 'VISIT_RESCHEDULED' },
  VISIT_RESCHEDULED: { key: 'VISIT_RESCHEDULED', label: 'Visit rescheduled', action: 'Confirm visit', next: 'VISIT_CONFIRMED' },
};

const workflowIndex = (status) => ['NO_SHOW', 'VISIT_RESCHEDULED'].includes(status)
  ? 3
  : Math.max(0, BROKER_STEPS.findIndex((step) => step.key === status));

const plotLabel = (plot) => {
  const plotNumber = plot?.plotNumber || plot?.referenceCode;
  if (!plotNumber) return plot?.name || 'Plot number not available';
  return `${plot.name || 'Plot'} — Plot No. ${plotNumber}`;
};

export default function BrokerCustomerWorkspace() {
  const notify = useNotify();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [updating, setUpdating] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const [emailCustomer, setEmailCustomer] = useState(null);
  const [callCustomer, setCallCustomer] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await fetchApi('/api/pickup-plot-inventory/brokers/me', { silent: true }));
    } catch (err) {
      setError(err?.message || 'Could not load your assigned customers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const customers = useMemo(() => (Array.isArray(data?.customers) ? data.customers : []), [data?.customers]);
  const summary = useMemo(() => ({
    total: customers.length,
    completed: customers.filter((customer) => customer.tripCompleted).length,
    waiting: customers.filter((customer) => !customer.tripCompleted).length,
  }), [customers]);
  const visibleCustomers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return customers.filter((customer) => {
      if (customer.brokerWorkflow?.status === 'CLOSED_NO_INTEREST') return false;
      if (filter === 'history' && customer.brokerWorkflow?.status !== 'PLOT_SELECTED') return false;
      if (filter === 'completed' && !customer.tripCompleted) return false;
      if (filter === 'waiting' && customer.tripCompleted) return false;
      if (!needle) return true;
      return [customer.name, customer.company, customer.phone, customer.email, customer.plot?.name, customer.plot?.plotNumber, customer.plot?.referenceCode]
        .some((value) => String(value || '').toLowerCase().includes(needle));
    });
  }, [customers, filter, search]);

  const advanceWorkflow = async (customer, requestedStatus, details = {}) => {
    if (!customer.tripCompleted || !customer.brokerWorkflow) return;
    if (!requestedStatus) return;
    setUpdating(customer.assignmentKey);
    setError('');
    try {
      const profileQuery = data?.isAdminOverview && customer.assignedStaff?.profileId
        ? `?assignedProfileId=${encodeURIComponent(customer.assignedStaff.profileId)}`
        : '';
      const result = await fetchApi(
        `/api/pickup-plot-inventory/brokers/me/assignments/${encodeURIComponent(customer.assignmentKey)}/workflow${profileQuery}`,
        { method: 'PATCH', body: JSON.stringify({ status: requestedStatus, ...details }) },
      );
      setData((current) => ({
        ...current,
        customers: current.customers.map((row) => (
          row.assignmentKey === customer.assignmentKey
            ? {
              ...row,
              plot: result.plot || row.plot,
              brokerWorkflow: { status: result.status, updatedAt: result.statusUpdatedAt, visitScheduledAt: result.visitScheduledAt },
            }
            : row
        )),
      }));
      if (result.status === 'PLOT_SELECTED') {
        notify.success(`${customer.name}'s selected plot was sent to the Billing Department.`);
      } else {
        const completedStep = BROKER_STEPS.find((step) => step.key === result.status) || SPECIAL_STEPS[result.status];
        notify.success(`${customer.name}: ${completedStep?.label || 'Site visit updated'}.`);
      }
    } catch (err) {
      setError(err?.message || 'Could not update the site visit.');
    } finally {
      setUpdating(null);
    }
  };

  const assignSalesExecutive = async (customer, targetProfileId) => {
    if (!data?.isAdminOverview || !targetProfileId) return;
    setAssigning(customer.assignmentKey);
    setError('');
    try {
      const result = await fetchApi(
        `/api/pickup-plot-inventory/brokers/me/assignments/${encodeURIComponent(customer.assignmentKey)}/assign`,
        { method: 'PATCH', body: JSON.stringify({ targetProfileId: Number(targetProfileId) }) },
      );
      notify.success(`${customer.name} assigned to ${result.assignedStaff?.name || 'Sales Executive'}.`);
      await load();
    } catch (err) {
      setError(err?.message || 'Could not assign the Sales Executive.');
    } finally {
      setAssigning(null);
    }
  };

  return (
    <>
      <main className="transport-workspace" data-testid="broker-customer-workspace">
      <header className="workspace-page-heading site-visit-heading-row">
        <h1><MapPin size={21} aria-hidden="true" /> <span>Site Visits</span><PageHeaderInfo popover description="Manage customer visits, attendance, and plot selection." /></h1>
        <button type="button" role="tab" aria-selected={filter === 'history'} className={`site-visit-history-button${filter === 'history' ? ' active' : ''}`} onClick={() => setFilter('history')}>History</button>
      </header>
      <section className="transport-summary site-visit-summary-row" aria-label="Customer summary" style={{ display: 'flex', alignItems: 'center', flexWrap: 'nowrap', gap: '0.65rem', margin: '1rem 0' }}>
        <CompactStatChip icon={Users} label="All customers" value={summary.total} color="#7c3aed" active={filter === 'all'} onClick={() => setFilter('all')} />
        <CompactStatChip icon={CheckCircle2} label="Ready for visit" value={summary.completed} color="#10b981" active={filter === 'completed'} onClick={() => setFilter(filter === 'completed' ? 'all' : 'completed')} />
        <CompactStatChip icon={Clock3} label="Waiting for trip" value={summary.waiting} color="#2563eb" active={filter === 'waiting'} onClick={() => setFilter(filter === 'waiting' ? 'all' : 'waiting')} />
        <nav
          className="transport-toolbar site-visit-toolbar"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flex: '1 1 auto', flexWrap: 'nowrap', gap: 12, minWidth: 0, margin: '0 0 0 auto' }}
          aria-label="Site visit controls"
        >
          <div className="transport-tabs" role="tablist" aria-label="Customer filters">
            {[
              ['all', 'All'], ['completed', 'Trip completed'], ['waiting', 'Not completed'],
            ].map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>{label}</button>
            ))}
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '0 1 340px', minWidth: 210, maxWidth: 340, padding: '0 10px', border: '1px solid var(--border-color)', borderRadius: 11, background: 'var(--card-bg, var(--subtle-bg-2))' }}>
            <Search size={16} aria-hidden="true" style={{ flex: '0 0 16px', color: 'var(--text-secondary)' }} />
            <input aria-label="Search assigned customers" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search customers…" style={{ width: '100%', minWidth: 0, padding: '10px 2px', border: 0, outline: 0, background: 'transparent', color: 'var(--text-primary)' }} />
          </label>
        </nav>
      </section>

      {error && <div className="transport-error" role="alert">{error}</div>}
      {loading && !data && <div className="transport-loading" role="status">Loading your assigned customers…</div>}
      {loading && data && <div className="transport-loading" role="status">Refreshing data…</div>}
      {!loading && !error && visibleCustomers.length === 0 && (
        <section className="transport-empty">
          <span><Users size={28} /></span>
          <h2>No customers found</h2>
          <p>{customers.length ? 'No assigned customers match this filter.' : 'Customers assigned by your administrator will appear here.'}</p>
        </section>
      )}

      <section aria-label="Assigned customers" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 310px), 1fr))', gap: 14 }}>
        {visibleCustomers.map((customer) => (
          <CustomerCard
            key={customer.assignmentKey}
            customer={customer}
            updating={updating === customer.assignmentKey}
            assigning={assigning === customer.assignmentKey}
            adminOverview={Boolean(data?.isAdminOverview)}
            assignmentOptions={data?.assignmentOptions || []}
            onAdvance={(status, details) => advanceWorkflow(customer, status, details)}
            onAssign={(targetProfileId) => assignSalesExecutive(customer, targetProfileId)}
            onEmail={() => setEmailCustomer(customer)}
            onCall={() => setCallCustomer(customer)}
          />
        ))}
      </section>
      </main>
      {emailCustomer && (
        <Inbox
          composeOnly
          initialComposeTo={emailCustomer.email}
          initialComposeContactId={emailCustomer.id}
          onComposeClose={() => setEmailCustomer(null)}
          onComposeSent={() => {
            window.history.pushState({}, '', '/inbox');
            window.dispatchEvent(new PopStateEvent('popstate'));
          }}
        />
      )}
      {callCustomer && (
        <CallifiedCallDialog
          customer={{ name: callCustomer.name, phone: callCustomer.phone, subtitle: callCustomer.email || callCustomer.company || null }}
          endpoints={{
            context: `/api/pickup-plot-inventory/calling/customers/${callCustomer.id}/context`,
            campaigns: '/api/pickup-plot-inventory/calling/campaigns',
            aiCall: `/api/pickup-plot-inventory/calling/customers/${callCustomer.id}/ai-call`,
            manualCall: `/api/pickup-plot-inventory/calling/customers/${callCustomer.id}/manual-call`,
          }}
          historyHref="/callified-data"
          onClose={() => setCallCustomer(null)}
        />
      )}
    </>
  );
}

function CustomerCard({ customer, updating, assigning, adminOverview, assignmentOptions, onAdvance, onAssign, onEmail, onCall }) {
  const [visitScheduledAt, setVisitScheduledAt] = useState('');
  const [selectedPlotId, setSelectedPlotId] = useState(String(customer.plot?.id || ''));
  const [selectedAssigneeId, setSelectedAssigneeId] = useState('');
  const initials = String(customer.name || '?').split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
  const workflowStatus = customer.brokerWorkflow?.status;
  const siteVisitAt = customer.brokerWorkflow?.visitScheduledAt || customer.dropOffAt || customer.scheduledDropOffAt;
  const canMarkPlotShown = customer.tripCompleted
    && Boolean(siteVisitAt)
    && ['READY_TO_SCHEDULE', 'VISIT_SCHEDULED', 'VISIT_CONFIRMED', 'REMINDER_SENT'].includes(workflowStatus);
  const index = workflowIndex(canMarkPlotShown ? 'ATTENDED' : workflowStatus);
  const currentStep = canMarkPlotShown
    ? { label: 'Ready to show plot', action: 'Mark plot shown', next: 'PLOT_SHOWN' }
    : SPECIAL_STEPS[workflowStatus] || BROKER_STEPS[index];
  const needsSchedule = workflowStatus === 'NO_SHOW';
  const needsAttendance = workflowStatus === 'REMINDER_SENT' && !canMarkPlotShown;
  const needsPlotSelection = workflowStatus === 'PLOT_SHOWN';
  const handedToBilling = workflowStatus === 'PLOT_SELECTED';
  const noShow = workflowStatus === 'NO_SHOW';

  const submitSchedule = () => {
    if (!visitScheduledAt) return;
    onAdvance('VISIT_RESCHEDULED', { visitScheduledAt });
  };
  return (
    <article className="transport-trip-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <header style={{ alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', gap: 11, minWidth: 0 }}>
          <span style={{ display: 'grid', placeItems: 'center', width: 42, height: 42, borderRadius: 13, flex: '0 0 auto', background: 'color-mix(in srgb, var(--primary-color, var(--accent-color)) 14%, transparent)', color: 'var(--primary-color, var(--accent-color))', fontWeight: 800 }}>{initials}</span>
          <div style={{ minWidth: 0 }}><h2 style={{ marginTop: 0 }}>{customer.name}</h2><p>{customer.company || 'Individual customer'}</p></div>
        </div>
        <span className={`transport-status${customer.tripCompleted ? ' status-completed' : ''}`} style={customer.tripCompleted ? undefined : { background: '#fef3c7', color: '#92400e' }}>
          {customer.tripMessage}
        </span>
      </header>

      {adminOverview && (
        <span className="transport-next-badge">
          {customer.awaitingAssignment ? 'Awaiting Sales Executive assignment' : `Assigned to ${customer.assignedStaff?.name || 'staff'}`}
        </span>
      )}

      <div style={{ display: 'grid', gap: 9, color: 'var(--text-secondary)', fontSize: '.82rem' }}>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><MapPin size={15} /> {customer.plot ? plotLabel(customer.plot) : 'Plot not assigned'}</span>
        {customer.plot?.address && <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Building2 size={15} /> {customer.plot.address}</span>}
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Clock3 size={15} /> Pickup time: {customer.pickupAt || customer.scheduledPickupAt ? new Date(customer.pickupAt || customer.scheduledPickupAt).toLocaleString() : 'Pending'}</span>
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}><CalendarClock size={15} /> Site visit time: {siteVisitAt ? new Date(siteVisitAt).toLocaleString() : 'Pending'}</span>
      </div>

      <div style={{ padding: 12, borderRadius: 12, background: customer.tripCompleted ? 'rgba(16,185,129,.10)' : 'var(--subtle-bg-2)', color: customer.tripCompleted ? '#047857' : 'var(--text-secondary)', fontSize: '.8rem', fontWeight: 700 }}>
        {customer.tripCompleted
          ? 'Trip completed — customer is ready for site visit management.'
          : 'Trip is not started yet.'}
      </div>

      {customer.tripCompleted && customer.brokerWorkflow && (
        <section aria-label={`Site visit process for ${customer.name}`} style={{ display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
            <span style={{ fontSize: '.68rem', color: 'var(--text-secondary)', fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase' }}>Site visit process</span>
            <strong style={{ color: noShow ? '#b45309' : handedToBilling ? '#047857' : 'var(--primary-color, var(--accent-color))', fontSize: '.78rem' }}>{currentStep.label}</strong>
          </div>
          <div className="transport-progress" aria-label={`Site visit progress: ${currentStep.label}`} style={{ gridTemplateColumns: `repeat(${BROKER_STEPS.length - 1}, 1fr)`, margin: 0 }}>
            {BROKER_STEPS.slice(0, -1).map((step, stepIndex) => <span key={step.key} className={stepIndex < index ? 'done' : ''} />)}
          </div>
          <small style={{ color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            Schedule the visit, record attendance, show the plot, and send a selected plot to Billing.
          </small>
        </section>
      )}

      {customer.tripCompleted && needsSchedule && !customer.awaitingAssignment && (
        <div style={{ display: 'grid', gap: 8 }}>
          <label style={{ display: 'grid', gap: 5, color: 'var(--text-secondary)', fontSize: '.75rem', fontWeight: 700 }}>
            Visit date and time
            <input className="input-field" type="datetime-local" aria-label={`Visit date and time for ${customer.name}`} value={visitScheduledAt} onChange={(event) => setVisitScheduledAt(event.target.value)} />
          </label>
          <button type="button" className="transport-primary-button" onClick={submitSchedule} disabled={updating || !visitScheduledAt} style={{ width: '100%' }}>
            <CalendarClock size={16} /> {updating ? 'Updating…' : currentStep.action}
          </button>
        </div>
      )}
      {customer.tripCompleted && needsAttendance && !customer.awaitingAssignment && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <button type="button" className="transport-map-button" onClick={() => onAdvance('NO_SHOW')} disabled={updating}>
            <UserX size={16} /> No-show
          </button>
          <button type="button" className="transport-primary-button" onClick={() => onAdvance('ATTENDED')} disabled={updating}>
            <UserCheck size={16} /> Attendance
          </button>
        </div>
      )}
      {customer.tripCompleted && needsPlotSelection && !customer.awaitingAssignment && (
        <div style={{ display: 'grid', gap: 8 }}>
          <label style={{ display: 'grid', gap: 5, color: 'var(--text-secondary)', fontSize: '.75rem', fontWeight: 700 }}>
            Select the customer&apos;s plot
            <select
              className="input-field"
              aria-label={`Selected plot for ${customer.name}`}
              value={selectedPlotId}
              onChange={(event) => setSelectedPlotId(event.target.value)}
            >
              <option value="">Choose plot number</option>
              {(customer.plotOptions || []).map((plot) => (
                <option key={plot.id} value={plot.id}>{plotLabel(plot)}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="transport-primary-button"
            onClick={() => onAdvance('PLOT_SELECTED', { plotId: Number(selectedPlotId) })}
            disabled={updating || !selectedPlotId}
            style={{ width: '100%' }}
          >
            {updating ? 'Updatingâ€¦' : currentStep.action}<ArrowRight size={16} />
          </button>
        </div>
      )}
      {customer.tripCompleted && currentStep?.next && !needsSchedule && !needsAttendance && !needsPlotSelection && !handedToBilling && !customer.awaitingAssignment && (
        <button type="button" className="transport-primary-button" onClick={() => onAdvance(currentStep.next)} disabled={updating} style={{ width: '100%' }}>
          {workflowStatus === 'VISIT_CONFIRMED' && <Bell size={16} />}
          {updating ? 'Updating…' : currentStep.action}<ArrowRight size={16} />
        </button>
      )}
      {customer.tripCompleted && handedToBilling && (
        <span className="transport-complete-label" style={{ justifyContent: 'center' }}><CheckCircle2 size={16} /> Selected plot sent to Billing Department</span>
      )}
      {customer.awaitingAssignment && (
        <div style={{ display: 'grid', gap: 8 }}>
          <label style={{ display: 'grid', gap: 5, color: 'var(--text-secondary)', fontSize: '.75rem', fontWeight: 700 }}>
            Assign Sales Executive
            <select
              className="input-field"
              aria-label={`Assign Sales Executive for ${customer.name}`}
              value={selectedAssigneeId}
              onChange={(event) => setSelectedAssigneeId(event.target.value)}
            >
              <option value="">Choose Sales Executive</option>
              {assignmentOptions.map((person) => <option key={person.profileId} value={person.profileId}>{person.name}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="transport-primary-button"
            onClick={() => onAssign(selectedAssigneeId)}
            disabled={assigning || !selectedAssigneeId}
            style={{ width: '100%' }}
          >
            <Users size={16} /> {assigning ? 'Assigningâ€¦' : 'Assign Sales Executive'}
          </button>
        </div>
      )}

      <footer style={{ marginTop: 'auto' }}>
        {customer.email && (
          <button
            type="button"
            className="transport-map-button"
            aria-label={`Email ${customer.name}`}
            onClick={onEmail}
          >
            <Mail size={16} /> Email
          </button>
        )}
        {customer.phone && (
          <button
            type="button"
            className="transport-primary-button"
            aria-label={`Call ${customer.name}`}
            onClick={onCall}
          >
            <Phone size={16} /> Call customer
          </button>
        )}
      </footer>
    </article>
  );
}
