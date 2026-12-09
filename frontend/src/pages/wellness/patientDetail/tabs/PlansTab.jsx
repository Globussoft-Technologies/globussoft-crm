import { useMemo, useState } from 'react';
import { CalendarClock, CheckCircle2, Clock3, Package, Wallet } from 'lucide-react';
import { formatDate, formatDateTime } from '../../../../utils/date';
import { formatMoney } from '../../../../utils/money';
import { DateRangeFilter, resolveDateRange, EMPTY_DATE_FILTER } from '../../../../components/wellness/DateRangeFilter';

function parseServiceIds(value) {
  if (Array.isArray(value)) return value.map(Number).filter(Number.isFinite);
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map(Number).filter(Number.isFinite) : [];
  } catch {
    return [];
  }
}

function parseServiceSessions(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value || 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function assignedAt(plan) {
  return plan.startedAt || plan.createdAt;
}

function statusLabel(status) {
  const normalized = String(status || 'active').toLowerCase();
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

// The clinic's Packages tab shows packages assigned from the package catalog.
// Treatment plans created manually in the old inline form are not catalog
// package assignments and are intentionally excluded.
export default function PlansTab({ patient, services = [] }) {
  const [filter, setFilter] = useState(EMPTY_DATE_FILTER);
  const [rangeStart, rangeEnd] = resolveDateRange(filter);
  const serviceById = useMemo(() => new Map(services.map((service) => [Number(service.id), service])), [services]);
  const allPackages = (patient.treatmentPlans || []).filter((plan) => plan.servicePackageId != null);
  const packages = (rangeStart && rangeEnd)
    ? allPackages.filter((plan) => {
        const timestamp = assignedAt(plan) ? new Date(assignedAt(plan)).getTime() : NaN;
        return timestamp >= rangeStart.getTime() && timestamp <= rangeEnd.getTime();
      })
    : allPackages;

  return (
    <div>
      {allPackages.length > 0 && (
        <div
          className="glass"
          style={{
            padding: '0.6rem 0.85rem', display: 'flex', flexWrap: 'wrap',
            alignItems: 'center', gap: '0.6rem', marginBottom: '0.75rem',
          }}
        >
          <DateRangeFilter value={filter} onChange={setFilter} label="Filter by assigned date" />
          <span style={{ marginLeft: 'auto', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            {packages.length === allPackages.length
              ? `${allPackages.length} assigned package${allPackages.length === 1 ? '' : 's'}`
              : `${packages.length} of ${allPackages.length} assigned packages`}
          </span>
        </div>
      )}

      <div style={{ display: 'grid', gap: '0.75rem' }}>
        {allPackages.length === 0 && (
          <div className="glass" style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            No packages assigned to this patient yet.
          </div>
        )}
        {allPackages.length > 0 && packages.length === 0 && (
          <div className="glass" style={{ padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
            No packages in the selected range.
          </div>
        )}

        {packages.map((plan) => {
          const pkg = plan.servicePackage || {};
          const serviceIds = parseServiceIds(pkg.serviceIds);
          const serviceSessions = parseServiceSessions(pkg.serviceSessions);
          const completed = Number(plan.completedSessions) || 0;
          const totalVisits = Number(plan.totalSessions) || Number(pkg.sessions) || 0;
          const progress = totalVisits > 0 ? Math.min(100, Math.round((completed / totalVisits) * 100)) : 0;
          const validityDays = Number(pkg.validityDays) || 0;

          return (
            <article key={plan.id} className="glass" style={{ padding: '1rem', display: 'grid', gap: '0.85rem' }}>
              <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '0.75rem' }}>
                <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'flex-start', minWidth: 0, flex: 1 }}>
                  <Package size={18} color="var(--accent-color)" style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 600 }}>{pkg.name || plan.name}</h3>
                    {pkg.description && (
                      <p style={{ margin: '0.3rem 0 0', color: 'var(--text-secondary)', fontSize: '0.82rem' }}>{pkg.description}</p>
                    )}
                  </div>
                </div>
                <span style={{ fontSize: '0.75rem', padding: '0.25rem 0.55rem', borderRadius: 999, background: 'var(--subtle-bg-2)', color: 'var(--text-secondary)' }}>
                  {statusLabel(plan.status)}
                </span>
              </header>

              <section aria-label="Services included" style={{ display: 'grid', gap: '0.4rem' }}>
                <strong style={{ fontSize: '0.78rem' }}>Services included</strong>
                {serviceIds.length > 0 ? serviceIds.map((id) => {
                  const service = pkg.services?.find((item) => Number(item.id) === id) || serviceById.get(id);
                  const count = serviceSessions?.[String(id)] ?? pkg.sessions;
                  return (
                    <div key={id} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '0.25rem 0.75rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                      <span>{service?.name || `Service #${id}`}</span>
                      <span>
                        {count ? `${count} session${Number(count) === 1 ? '' : 's'}` : ''}
                        {service?.durationMin ? `${count ? ' · ' : ''}${service.durationMin} min each` : ''}
                      </span>
                    </div>
                  );
                }) : (
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                    {plan.service?.name || 'Service details unavailable'}
                  </span>
                )}
                {pkg.sessionMode && (
                  <span style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                    {pkg.sessionMode === 'separate' ? 'Services scheduled in separate visits' : 'Services combined into each visit where available'}
                  </span>
                )}
              </section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: '0.65rem' }}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', fontSize: '0.78rem' }}>
                  <CheckCircle2 size={14} color="var(--success-color)" style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>{completed} of {totalVisits || '—'} visits completed</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  <CalendarClock size={14} style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>Assigned {assignedAt(plan) ? formatDateTime(assignedAt(plan)) : 'date unavailable'}</span>
                </div>
                {pkg.createdAt && (
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    <CalendarClock size={14} style={{ marginTop: 2, flexShrink: 0 }} />
                    <span>Package created {formatDateTime(pkg.createdAt)}</span>
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  <Clock3 size={14} style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>
                    {validityDays > 0
                      ? `Valid for ${validityDays} days${plan.nextDueAt ? ` · until ${formatDate(plan.nextDueAt)}` : ''}`
                      : plan.nextDueAt ? `Valid until ${formatDate(plan.nextDueAt)}` : 'No expiry'}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', fontSize: '0.78rem' }}>
                  <Wallet size={14} style={{ marginTop: 2, flexShrink: 0, color: 'var(--text-secondary)' }} />
                  <span>{formatMoney(plan.totalPrice ?? pkg.price ?? 0, { currency: pkg.currency || 'INR' })}</span>
                </div>
              </div>

              <div role="progressbar" aria-label={`${pkg.name || plan.name} visit progress`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} style={{ height: 6, borderRadius: 999, overflow: 'hidden', background: 'var(--subtle-bg-3)' }}>
                <div style={{ width: `${progress}%`, height: '100%', background: 'var(--success-color)' }} />
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
