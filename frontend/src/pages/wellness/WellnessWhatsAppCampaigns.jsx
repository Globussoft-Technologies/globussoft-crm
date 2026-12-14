import { useEffect, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Megaphone, Plus, RefreshCw, Search } from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { usePermissions } from '../../hooks/usePermissions';
import { WELLNESS_CAMPAIGN_CATEGORIES } from '../../utils/wellnessCampaignCategories';
import WellnessCampaignComposer from './WellnessCampaignComposer';
import './whatsapp/campaigns.css';

const base = '/wellness/whatsapp/campaigns';
const api = '/api/marketing/wellness-whatsapp/campaigns';
const milestones = ['pending', 'sent', 'delivered', 'read', 'failed'];
const explanations = {
  queued: 'Waiting to be sent', pending: 'Waiting to be sent', sending: 'Being sent',
  sent: 'Accepted by WhatsApp', delivered: 'Delivered to the recipient',
  read: 'Read by the recipient', failed: 'Delivery failed',
};
const label = value => value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
const categoryName = key => WELLNESS_CAMPAIGN_CATEGORIES.find(item => item.key === key)?.label || '';
const dateText = value => value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const percentage = (count, total) => new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(total ? count / total : 0);

function useCampaignData(url) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    fetchApi(url, { silent: true })
      .then(data => { if (active) setResult({ url, revision, data }); })
      .catch(error => { if (active) setResult({ url, revision, error: error.message || 'Unable to load campaigns.' }); });
    return () => { active = false; };
  }, [url, revision]);
  const current = result?.url === url && result.revision === revision;
  return { data: current ? result.data : null, error: current ? result.error : null, loading: !current,
    priorCampaign: result?.data?.campaign, refresh: () => setRevision(value => value + 1) };
}

function Refresh({ refresh, loading }) {
  return <button type="button" onClick={refresh} disabled={loading}><RefreshCw size={15} />Refresh</button>;
}

function CampaignStatus({ status }) {
  if (!status) return '—';
  const key = String(status).toLowerCase();
  return <span className="wac-status" data-status={key}>{key === 'queued' ? 'Pending' : label(key)}</span>;
}

function SearchField({ value, onChange, title }) {
  return <label className="wac-search"><Search size={16} /><input className="naked-input" type="search" aria-label={title} placeholder={title} value={value} onChange={e => onChange(e.target.value)} /></label>;
}

function Count({ count, total }) {
  return <span className="wac-count"><strong>{count ?? 0}</strong><small>{percentage(count || 0, total)}</small></span>;
}

function Cell({ title, children }) {
  return <td data-label={title}>{children}</td>;
}

function CampaignOverview() {
  const { data, loading, error, refresh } = useCampaignData(api);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('newest');
  const [composing, setComposing] = useState(false);
  const { hasPermission } = usePermissions();
  const navigate = useNavigate();
  const items = data?.items || [];
  const query = search.trim().toLowerCase();
  const visible = items.filter(item => (!status || item.status === status) &&
    [item.name, item.templateName, categoryName(item.categoryKey)].some(value => value?.toLowerCase().includes(query)))
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      const order = new Date(b.createdAt) - new Date(a.createdAt) || b.id - a.id;
      return sort === 'oldest' ? -order : order;
    });

  return <main className="wellness-wa-campaigns">
    <header className="wac-header"><div><div className="wac-channel"><Megaphone size={16} />WhatsApp</div><h1>Campaigns</h1></div>
      <div className="wac-actions">
        {hasPermission('marketing', 'write') && <button className="wac-primary" onClick={() => setComposing(true)}><Plus size={17} />Create campaign</button>}
      </div>
    </header>
    <section className="wac-panel" aria-label="Campaign overview">
      <div className="wac-toolbar"><SearchField title="Search campaigns" value={search} onChange={setSearch} />
        <select aria-label="Filter by status" value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option>{Array.from(new Set([...items.map(item => item.status), status].filter(Boolean))).sort().map(s => <option key={s}>{s}</option>)}</select>
        <select aria-label="Sort campaigns" value={sort} onChange={e => setSort(e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="name">Name A–Z</option></select>
        <Refresh refresh={refresh} loading={loading} /></div>
      {error ? <p className="wac-state" role="alert">{error}</p> : loading ? <p className="wac-state" role="status">Loading campaigns…</p> :
        !visible.length ? <p className="wac-state">{items.length ? 'No campaigns match your filters.' : 'No WhatsApp campaigns yet.'}</p> :
        <div className="wac-scroll"><table><thead><tr>{['Campaign', 'Recipients', 'Channel', 'Created', 'Scheduled', ...milestones.map(label), 'Status'].map(title => <th scope="col" key={title}>{title}</th>)}</tr></thead>
          <tbody>{visible.map(item => <tr key={item.id} className="wac-campaign-row" onClick={event => {
            if (!event.target.closest('a')) navigate(base + '/' + item.id);
          }}>
            <Cell title="Campaign"><Link to={base + '/' + item.id}>{item.name}</Link><small>{categoryName(item.categoryKey)}</small></Cell>
            <Cell title="Recipients">{item.counts.all}</Cell><Cell title="Channel">WhatsApp</Cell><Cell title="Created">{dateText(item.createdAt)}</Cell><Cell title="Scheduled">{dateText(item.scheduledAt)}</Cell>
            {milestones.map(key => <Cell key={key} title={label(key)}><Count count={item.counts[key]} total={item.counts.all} /></Cell>)}
            <Cell title="Status"><CampaignStatus status={item.status} /></Cell>
          </tr>)}</tbody></table></div>}
    </section>
    {composing && <WellnessCampaignComposer onClose={() => setComposing(false)} onSaved={id => navigate(base + '/' + id)} />}
  </main>;
}

function CampaignReport({ id }) {
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ q: search.trim(), status, page: String(page) });
  const { data, priorCampaign, loading, error, refresh } = useCampaignData(api + '/' + encodeURIComponent(id) + '?' + query);
  const campaign = data?.campaign || priorCampaign;
  const totalPages = data ? Math.ceil(data.total / data.pageSize) : 0;

  return <main className="wellness-wa-campaigns">
    <Link className="wac-back" to={base}><ArrowLeft size={16} />All campaigns</Link>
    <header className="wac-header"><div><h1>{campaign?.name || 'Campaign report'}</h1>
      {campaign && <div className="wac-meta"><CampaignStatus status={campaign.status} /><span>WhatsApp</span><span>{categoryName(campaign.categoryKey)}</span><span>{campaign.templateName}</span></div>}
    </div><Refresh refresh={refresh} loading={loading} /></header>
    {campaign && <>
      <dl className="wac-dates"><div><dt>Created</dt><dd>{dateText(campaign.createdAt)}</dd></div><div><dt>Scheduled</dt><dd>{dateText(campaign.scheduledAt)}</dd></div></dl>
      <div className="wac-metrics" aria-label="Campaign delivery metrics"><div><span>Recipients</span><strong>{campaign.counts.all}</strong></div>
        {milestones.map(key => <div key={key}><span>{label(key)}</span><Count count={campaign.counts[key]} total={campaign.counts.all} /></div>)}</div>
    </>}
    <section className="wac-panel" aria-label="Campaign recipients"><div className="wac-toolbar"><h2>Recipients</h2>
      <SearchField title="Search by name or phone" value={search} onChange={value => { setSearch(value); setPage(1); }} /></div>
      {campaign && <div className="wac-tabs" role="group" aria-label="Filter recipients by delivery status">
        {['all', ...milestones].map(key => <button key={key} aria-pressed={key === status} onClick={() => { setStatus(key); setPage(1); }}>{label(key)} <span>{campaign.counts[key]}</span></button>)}</div>}
      {error ? <p className="wac-state" role="alert">{error}</p> : loading ? <p className="wac-state" role="status">Loading recipients…</p> :
        !data.items.length ? <p className="wac-state">No recipients match this view.</p> :
        <div className="wac-scroll"><table className="wac-recipients"><thead><tr>{['Recipient', 'Phone', 'Message', 'Status', 'Delivery details'].map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
          <tbody>{data.items.map(item => <tr key={item.id}><Cell title="Recipient">{item.name || '—'}</Cell><Cell title="Phone">{item.phone || '—'}</Cell>
            <Cell title="Message"><span className="wac-body">{item.body || '—'}</span></Cell><Cell title="Status"><CampaignStatus status={item.status} /></Cell>
            <Cell title="Delivery details">{item.errorMessage || explanations[item.status?.toLowerCase()] || '—'}</Cell></tr>)}</tbody></table></div>}
      {data && (totalPages > 1 || page > 1) && <nav className="wac-pager" aria-label="Recipient pages"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {Math.max(page, totalPages)}</span><button disabled={page >= totalPages} onClick={() => setPage(page + 1)}>Next</button></nav>}
    </section>
  </main>;
}

function ReportRoute() {
  const { id } = useParams();
  return <CampaignReport key={id} id={id} />;
}

export default function WellnessWhatsAppCampaigns() {
  return <Routes><Route index element={<CampaignOverview />} /><Route path=":id" element={<ReportRoute />} /></Routes>;
}
