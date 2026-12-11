import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, CalendarDays, Clock3, IndianRupee, Package, Pause, Play, UserRound, X } from 'lucide-react';
import { fetchApi } from '../../../utils/api';
import { useNotify } from '../../../utils/notify';
import { formatMoney } from '../../../utils/money';
import { formatDate } from '../../../utils/date';
import { statusColor } from './shared';

function Section({ title, icon: Icon, children }) {
  return (
    <section style={{ marginBottom: '1.35rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginBottom: '0.75rem', paddingBottom: '0.55rem', borderBottom: '1px solid var(--border-color)' }}>
        {Icon && <Icon size={16} aria-hidden="true" style={{ color: 'var(--primary-color, var(--accent-color))' }} />}
        <h3 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 650, letterSpacing: '0.01em', color: 'var(--text-primary)' }}>
          {title}
        </h3>
      </div>
      <div style={{ display: 'grid', gap: '0.55rem' }}>
        {children}
      </div>
    </section>
  );
}

function MetricCard({ label, value, icon: Icon }) {
  return (
    <div style={{ minWidth: 0, padding: '0.85rem', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-color)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.4rem', color: 'var(--text-secondary)', fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        {Icon && <Icon size={13} aria-hidden="true" />}
        {label}
      </div>
      <div style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 650, overflowWrap: 'anywhere' }}>{value}</div>
    </div>
  );
}

const SERVICE_STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'in_treatment', label: 'In treatment' },
  { value: 'completed', label: 'Completed' },
];

function serviceProgressFor(services, statuses) {
  const totalUnits = services.reduce((sum, service) => sum + (Number(service.sessions) || 1), 0);
  const completedUnits = services.reduce((sum, service) => {
    const weight = Number(service.sessions) || 1;
    const fraction = statuses[service.id] === 'completed'
      ? 1
      : statuses[service.id] === 'in_treatment'
        ? 0.5
        : 0;
    return sum + weight * fraction;
  }, 0);
  return {
    completedUnits: Math.round(completedUnits * 10) / 10,
    totalUnits,
    percent: totalUnits > 0 ? Math.round((completedUnits / totalUnits) * 100) : 0,
  };
}

function formatUnits(value) {
  return Number.isInteger(value) ? value : value.toFixed(1);
}

export default function TreatmentDetailModal({ treatment, canUpdate = false, onClose, onChanged }) {
  const notify = useNotify();
  const [currentTreatment, setCurrentTreatment] = useState(treatment);
  const [busyServiceId, setBusyServiceId] = useState(null);

  useEffect(() => setCurrentTreatment(treatment), [treatment]);

  const packageServices = currentTreatment.packageServices || (currentTreatment.service ? [{
    id: currentTreatment.service.id,
    name: currentTreatment.service.name,
    category: currentTreatment.service.category,
    sessions: currentTreatment.totalSessions,
    status: currentTreatment.serviceStatuses?.[currentTreatment.service.id] || 'active',
  }] : []);
  const serviceStatuses = currentTreatment.serviceStatuses || Object.fromEntries(
    packageServices.map((service) => [String(service.id), service.status || 'active']),
  );
  const serviceProgress = currentTreatment.serviceProgress || serviceProgressFor(packageServices, serviceStatuses);
  const statusLabel = currentTreatment.status ? currentTreatment.status.charAt(0).toUpperCase() + currentTreatment.status.slice(1) : 'Active';
  const progressPercent = packageServices.length
    ? serviceProgress.percent
    : currentTreatment.totalSessions > 0
      ? Math.round((currentTreatment.completedSessions / currentTreatment.totalSessions) * 100)
      : 0;
  const nextDueDate = currentTreatment.nextDueAt ? formatDate(currentTreatment.nextDueAt) : 'Not scheduled';
  const startDate = formatDate(currentTreatment.startedAt);
  const patientFacts = [
    ['Name', currentTreatment.patient?.name],
    ['Phone', currentTreatment.patient?.phone],
    ['Email', currentTreatment.patient?.email],
    ['Gender', currentTreatment.patient?.gender],
    ['Blood group', currentTreatment.patient?.bloodGroup],
    ['Date of birth', currentTreatment.patient?.dob ? formatDate(currentTreatment.patient.dob) : null],
    ['Allergies', currentTreatment.patient?.allergies],
    ['Notes', currentTreatment.patient?.notes],
  ].filter(([, value]) => value && value !== 'N/A');
  const planStatusColor = statusColor[currentTreatment.status] || statusColor.active;

  const updateStatus = async (newStatus) => {
    try {
      await fetchApi(`/api/wellness/treatment-plans/${currentTreatment.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: newStatus }),
      });
      notify.success(`Package marked as ${newStatus}`);
      onChanged && onChanged();
    } catch (_err) { /* fetchApi already surfaced the message */ }
  };

  const updateServiceStatus = async (serviceId, newStatus) => {
    const nextStatuses = { ...serviceStatuses, [String(serviceId)]: newStatus };
    setBusyServiceId(serviceId);
    try {
      const response = await fetchApi(`/api/wellness/treatment-plans/${currentTreatment.id}`, {
        method: 'PUT',
        body: JSON.stringify({ serviceStatuses: nextStatuses }),
      });
      const updated = response?.data || {
        ...currentTreatment,
        serviceStatuses: nextStatuses,
        packageServices: packageServices.map((service) => ({
          ...service,
          status: nextStatuses[String(service.id)],
        })),
        serviceProgress: serviceProgressFor(packageServices, nextStatuses),
      };
      setCurrentTreatment(updated);
      notify.success('Service status updated');
      onChanged?.(updated);
    } catch (_err) { /* fetchApi already surfaced the message */ }
    finally { setBusyServiceId(null); }
  };

  // Portalled to <body>, like ServiceDetailModal. The app shell's <main>
  // carries `animation: fadeIn ... forwards`, whose last keyframe leaves a
  // transform on the element — and a transformed ancestor becomes the
  // containing block for `position: fixed`. Rendered in place, this overlay
  // was anchored to the scrolling content column instead of the viewport, so
  // clicking a card near the bottom of the page opened the dialog somewhere
  // else entirely and the backdrop stopped short of the sidebar.
  return createPortal((
    <div
      role="presentation"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        display: 'grid',
        placeItems: 'center',
        padding: '1rem',
        background: 'rgba(18, 22, 20, 0.62)',
        backdropFilter: 'blur(5px)',
      }}
    >
      <div
        className="glass"
        role="dialog"
        aria-modal="true"
        aria-labelledby="treatment-detail-title"
        onClick={(event) => event.stopPropagation()}
        style={{
          width: 'min(760px, 100%)',
          maxHeight: 'min(90vh, 900px)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          padding: 0,
          border: '1px solid var(--border-color)',
          borderRadius: 18,
          background: 'var(--surface-color, var(--bg-color))',
          boxShadow: '0 28px 90px rgba(0,0,0,0.34)',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', padding: '1.2rem 1.4rem', borderBottom: '1px solid var(--border-color)', background: 'linear-gradient(135deg, var(--surface-color), var(--bg-color))' }}>
          <div style={{ display: 'grid', placeItems: 'center', width: 44, height: 44, flexShrink: 0, borderRadius: 12, background: 'var(--primary-color, var(--accent-color))', color: '#fff', boxShadow: '0 7px 18px rgba(0,0,0,0.12)' }}>
            <Package size={21} />
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ marginBottom: '0.15rem', color: 'var(--text-secondary)', fontSize: '0.66rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
              Patient package
            </div>
            <h2 id="treatment-detail-title" style={{ margin: 0, color: 'var(--text-primary)', fontSize: '1.15rem', lineHeight: 1.3, fontWeight: 700, overflowWrap: 'anywhere' }}>
              {currentTreatment.name}
            </h2>
            <div style={{ marginTop: '0.2rem', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
              {currentTreatment.patient?.name || 'Patient'} | Started {startDate}
            </div>
          </div>
          <span
            style={{
              flexShrink: 0,
              padding: '0.35rem 0.65rem',
              borderRadius: 999,
              border: `1px solid ${planStatusColor}55`,
              background: `${planStatusColor}18`,
              color: planStatusColor,
              fontSize: '0.67rem',
              fontWeight: 750,
              letterSpacing: '0.07em',
              textTransform: 'uppercase',
            }}
          >
            {statusLabel}
          </span>
          <button
            type="button"
            aria-label="Close package details"
            onClick={onClose}
            style={{ display: 'grid', placeItems: 'center', width: 34, height: 34, flexShrink: 0, border: '1px solid var(--border-color)', borderRadius: 9, background: 'transparent', color: 'var(--text-secondary)', cursor: 'pointer' }}
          >
            <X size={17} />
          </button>
        </header>

        <main style={{ minHeight: 0, overflowY: 'auto', padding: '1.25rem 1.4rem 0.5rem' }}>
          <Section title="Patient profile" icon={UserRound}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 170px), 1fr))', gap: '0.6rem' }}>
              {patientFacts.map(([label, value]) => (
                <div key={label} style={{ minWidth: 0, padding: '0.7rem 0.8rem', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-color)' }}>
                  <div style={{ marginBottom: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.64rem', fontWeight: 700, letterSpacing: '0.07em', textTransform: 'uppercase' }}>{label}</div>
                  <div style={{ color: 'var(--text-primary)', fontSize: '0.84rem', fontWeight: 550, overflowWrap: 'anywhere' }}>{value}</div>
                </div>
              ))}
            </div>
          </Section>

          {currentTreatment.service && !currentTreatment.servicePackageId && (
            <Section title="Service information" icon={Package}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 145px), 1fr))', gap: '0.6rem' }}>
                <MetricCard label="Category" value={currentTreatment.service.category || 'Not set'} />
                <MetricCard label="Base price" value={formatMoney(currentTreatment.service.basePrice || 0, { maximumFractionDigits: 0 })} icon={IndianRupee} />
                <MetricCard label="Duration" value={`${currentTreatment.service.durationMin || 0} min`} icon={Clock3} />
                <MetricCard label="Target radius" value={currentTreatment.service.targetRadiusKm ? `${currentTreatment.service.targetRadiusKm} km` : 'Unlimited'} />
              </div>
              {currentTreatment.service.description && (
                <p style={{ margin: '0.65rem 0 0', color: 'var(--text-secondary)', fontSize: '0.8rem', lineHeight: 1.5 }}>
                  {currentTreatment.service.description}
                </p>
              )}
            </Section>
          )}

          {packageServices.length > 0 && (
            <Section title="Included services" icon={Package}>
              <div
                data-testid="package-service-progress"
                style={{ marginBottom: '0.35rem', padding: '0.9rem 1rem', border: '1px solid var(--border-color)', borderRadius: 12, background: 'linear-gradient(135deg, var(--bg-color), var(--surface-color))' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', marginBottom: '0.65rem' }}>
                  <div>
                    <div style={{ color: 'var(--text-primary)', fontSize: '0.82rem', fontWeight: 650 }}>Service progress</div>
                    <div style={{ marginTop: '0.15rem', color: 'var(--text-secondary)', fontSize: '0.72rem' }}>
                      {formatUnits(serviceProgress.completedUnits)} of {formatUnits(serviceProgress.totalUnits)} weighted sessions
                    </div>
                  </div>
                  <div style={{ color: 'var(--primary-color, var(--accent-color))', fontSize: '1.3rem', fontWeight: 750 }}>{progressPercent}%</div>
                </div>
                <div style={{ height: 8, overflow: 'hidden', borderRadius: 999, background: 'var(--border-color)' }}>
                  <div style={{ height: '100%', width: `${progressPercent}%`, borderRadius: 999, background: 'var(--primary-color, var(--accent-color))', transition: 'width 240ms ease' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '0.55rem', color: 'var(--text-secondary)', fontSize: '0.69rem' }}>
                  <span style={{ width: 7, height: 7, flexShrink: 0, borderRadius: '50%', background: 'var(--primary-color, var(--accent-color))' }} />
                  In treatment counts as halfway; completed counts fully.
                </div>
              </div>

              <div style={{ display: 'grid', gap: '0.55rem' }}>
                {packageServices.map((service, index) => (
                  <article
                    key={service.id}
                    data-testid={`treatment-service-${service.id}`}
                    style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(142px, 172px)', alignItems: 'center', gap: '0.9rem', padding: '0.8rem', border: '1px solid var(--border-color)', borderRadius: 12, background: 'var(--surface-color)' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', minWidth: 0 }}>
                      <div style={{ display: 'grid', placeItems: 'center', width: 34, height: 34, flexShrink: 0, borderRadius: 9, background: 'var(--bg-color)', border: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: '0.72rem', fontWeight: 700 }}>
                        {String(index + 1).padStart(2, '0')}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ color: 'var(--text-primary)', fontSize: '0.84rem', lineHeight: 1.35, fontWeight: 650, overflowWrap: 'anywhere' }}>{service.name}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.28rem', color: 'var(--text-secondary)', fontSize: '0.7rem' }}>
                          <span>{service.sessions} {service.sessions === 1 ? 'session' : 'sessions'}</span>
                          {service.category && <><span aria-hidden="true">|</span><span>{service.category}</span></>}
                        </div>
                      </div>
                    </div>
                    {canUpdate ? (
                      <label style={{ display: 'grid', gap: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.63rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                        Status
                        <select
                          aria-label={`${service.name} status`}
                          data-testid={`treatment-service-status-${service.id}`}
                          value={serviceStatuses[String(service.id)] || service.status || 'active'}
                          disabled={busyServiceId !== null}
                          onChange={(event) => updateServiceStatus(service.id, event.target.value)}
                          style={{ width: '100%', minWidth: 0, height: 38, padding: '0 0.6rem', border: '1px solid var(--border-color)', borderRadius: 8, background: 'var(--bg-color)', color: 'var(--text-primary)', fontSize: '0.78rem', fontWeight: 550, letterSpacing: 0, textTransform: 'none' }}
                        >
                          {SERVICE_STATUS_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <div style={{ display: 'grid', gap: '0.25rem', color: 'var(--text-secondary)', fontSize: '0.63rem', fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
                        Status
                        <span style={{ color: 'var(--text-primary)', fontSize: '0.78rem', fontWeight: 550, letterSpacing: 0, textTransform: 'capitalize' }}>
                          {serviceStatuses[String(service.id)] || service.status || 'active'}
                        </span>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </Section>
          )}

          <Section title="Package summary" icon={CalendarDays}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 130px), 1fr))', gap: '0.6rem' }}>
              <MetricCard label="Total visits" value={currentTreatment.totalSessions} icon={CalendarDays} />
              <MetricCard label="Completed visits" value={currentTreatment.completedSessions} icon={Clock3} />
              <MetricCard label="Package value" value={formatMoney(currentTreatment.totalPrice || 0, { maximumFractionDigits: 0 })} icon={IndianRupee} />
              <MetricCard label="Started" value={startDate} icon={CalendarDays} />
              <MetricCard label="Next due" value={nextDueDate} icon={Clock3} />
            </div>
          </Section>
        </main>

        {canUpdate && <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', padding: '0.9rem 1.4rem', borderTop: '1px solid var(--border-color)', background: 'var(--surface-color)' }}>
          <button
            type="button"
            onClick={() => updateStatus(currentTreatment.status === 'active' ? 'paused' : 'active')}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', minHeight: 38, padding: '0.5rem 0.8rem', border: '1px solid var(--border-color)', borderRadius: 8, background: 'transparent', color: 'var(--text-primary)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' }}
          >
            {currentTreatment.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
            {currentTreatment.status === 'active' ? 'Pause package' : 'Resume package'}
          </button>
          <button
            type="button"
            onClick={() => updateStatus('cancelled')}
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', minHeight: 38, padding: '0.5rem 0.8rem', border: '1px solid color-mix(in srgb, var(--danger-color) 45%, transparent)', borderRadius: 8, background: 'color-mix(in srgb, var(--danger-color) 9%, transparent)', color: 'var(--danger-color)', fontSize: '0.78rem', fontWeight: 650, cursor: 'pointer' }}
          >
            <Ban size={14} /> Cancel package
          </button>
        </footer>}
      </div>
    </div>
  ), document.body);
}
