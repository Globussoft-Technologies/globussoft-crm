import {
  Activity,
  CalendarDays,
  CircleDollarSign,
  TrendingUp,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import WidgetCard, { Metric } from '../WidgetCard.jsx';
import { useWidgetData } from '../useWidgetData.js';
import { formatMoneyCompact } from '../../../utils/money.js';

function money(value, currency) {
  return value === null
    ? 'Unavailable'
    : formatMoneyCompact(Number(value) || 0, { currency });
}

function stageLabel(stage) {
  return String(stage || 'Other')
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
    .replace(/^Closed /, '');
}

export function GenericClosedRevenue({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals/stats');
  const value = data?.wonValue;
  const wonCount = Number(data?.wonCount) || 0;

  return (
    <WidgetCard title={meta?.title || 'Closed Revenue'} description={meta?.description} icon={CircleDollarSign} loading={loading} error={error}
      empty={!loading && !error && value !== null && wonCount === 0} emptyMessage="No won revenue has been recorded yet."
      linkTo="/pipeline" linkLabel="Open pipeline">
      <Metric value={money(value, data?.currency)} label={value === null ? undefined : 'won'}
        sub={value === null ? 'Add missing exchange rates to calculate this total.' : `${wonCount} closed-won deal${wonCount === 1 ? '' : 's'}`} />
    </WidgetCard>
  );
}

export function GenericExpectedRevenue({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals/stats');
  const value = data?.expectedValue;

  return (
    <WidgetCard title={meta?.title || 'Expected Revenue'} description={meta?.description} icon={Activity} loading={loading} error={error}
      empty={!loading && !error && value !== null && (Number(value) || 0) === 0} emptyMessage="No expected pipeline revenue yet."
      linkTo="/pipeline" linkLabel="Open pipeline">
      <Metric value={money(value, data?.currency)} label={value === null ? undefined : 'forecast'}
        sub={value === null ? 'Add missing exchange rates to calculate this forecast.' : 'Probability-weighted open deals'} />
    </WidgetCard>
  );
}

export function GenericTotalContacts({ meta }) {
  const { data, loading, error } = useWidgetData('/api/contacts?count=1');
  const total = Number(data?.total) || 0;

  return (
    <WidgetCard title={meta?.title || 'Total Contacts'} description={meta?.description} icon={Users} loading={loading} error={error}
      empty={!loading && !error && total === 0} emptyMessage="No contacts have been added yet."
      linkTo="/leads" linkLabel="Open leads">
      <Metric value={total.toLocaleString()} label="contacts" sub="Visible to your role" />
    </WidgetCard>
  );
}

export function GenericConversionRate({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals/stats');
  const total = Number(data?.totalDeals) || 0;
  const won = Number(data?.wonCount) || 0;
  const rate = total ? (won / total) * 100 : 0;

  return (
    <WidgetCard title={meta?.title || 'Conversion Rate'} description={meta?.description} icon={TrendingUp} loading={loading} error={error}
      empty={!loading && !error && total === 0} emptyMessage="No deals are available to calculate conversion."
      linkTo="/pipeline" linkLabel="Open pipeline">
      <Metric value={`${rate.toFixed(1)}%`} label="converted" sub={`${won} of ${total} deals won`} />
    </WidgetCard>
  );
}

export function GenericTotalDeals({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals/stats');
  const total = Number(data?.totalDeals) || 0;

  return (
    <WidgetCard title={meta?.title || 'Total Deals'} description={meta?.description} icon={CalendarDays} loading={loading} error={error}
      empty={!loading && !error && total === 0} emptyMessage="No deals are in the pipeline yet."
      linkTo="/pipeline" linkLabel="Open pipeline">
      <Metric value={total.toLocaleString()} label="deals" sub="Across all pipeline stages" />
    </WidgetCard>
  );
}

export function GenericDealsAnalytics({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals/stats');
  const rows = Array.isArray(data?.byStage) ? data.byStage : [];
  const maxValue = Math.max(1, ...rows.map((row) => Number(row.value) || 0));

  return (
    <WidgetCard title={meta?.title || 'Deals Analytics'} description={meta?.description} icon={Activity} loading={loading} error={error}
      empty={!loading && !error && rows.length === 0} emptyMessage="Pipeline stage values are not available."
      linkTo="/pipeline" linkLabel="Open analytics">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
        {rows.slice(0, 6).map((row) => {
          const value = Number(row.value) || 0;
          return (
            <div key={row.stage}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', fontSize: '0.76rem' }}>
                <span>{stageLabel(row.stage)}</span>
                <span style={{ color: 'var(--text-secondary)' }}>{money(row.value, data?.currency)}</span>
              </div>
              <div style={{ height: 7, marginTop: '0.25rem', borderRadius: 999, background: 'var(--subtle-bg-3)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.max(2, (value / maxValue) * 100)}%`, height: '100%', borderRadius: 999, background: 'var(--primary-color, var(--accent-color))' }} />
              </div>
            </div>
          );
        })}
      </div>
    </WidgetCard>
  );
}

export function GenericRecentDeals({ meta }) {
  const { data, loading, error } = useWidgetData('/api/deals?limit=4&orderBy=createdAt:desc');
  const deals = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];

  return (
    <WidgetCard title={meta?.title || 'Recent Deals'} description={meta?.description} icon={CalendarDays} loading={loading} error={error}
      empty={!loading && !error && deals.length === 0} emptyMessage="No deals are in the pipeline."
      linkTo="/pipeline" linkLabel="Open pipeline">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
        {deals.slice(0, 4).map((deal) => (
          <Link key={deal.id} to={`/pipeline?dealId=${deal.id}`}
            style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.45rem', borderRadius: 8, color: 'inherit', textDecoration: 'none', background: 'var(--subtle-bg-3)' }}>
            <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: String(deal.stage || '').toLowerCase().includes('won') ? 'var(--success-color)' : 'var(--primary-color, var(--accent-color))' }} />
            <span style={{ minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{deal.title || `Deal ${deal.id}`}</span>
              <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-secondary)' }}>Status: {stageLabel(deal.stage).toUpperCase()}</span>
            </span>
          </Link>
        ))}
      </div>
    </WidgetCard>
  );
}
