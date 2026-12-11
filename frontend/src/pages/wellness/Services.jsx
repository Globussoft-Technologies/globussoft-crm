import { useCallback, useEffect, useRef, useState, useContext } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Sparkles,
  Plus,
  Package,
} from 'lucide-react';
import { fetchApi } from '../../utils/api';
import { useNotify } from '../../utils/notify';
import { usePermissions } from '../../hooks/usePermissions';
import { AuthContext } from '../../App';
// Issue #816: Reusable CSV import/export toolbar for the service catalog.
import CsvImportExportToolbar from '../../components/wellness/CsvImportExportToolbar';
import PageHeader, { DashboardBackLink } from '../../components/PageHeader';
import TabBtn from './services/TabBtn';
import CatalogTab from './services/CatalogTab';
import ActivePackagesTab from './services/ActivePackagesTab';
import usePackageCheckout from './services/usePackageCheckout';
import ServiceDetailModal from './services/ServiceDetailModal';

const SERVICE_PAGE_SIZE = 24;

export default function Services() {
  const notify = useNotify();
  const { hasPermission, isReady: permsReady, userType } = usePermissions();
  const { user, tenant } = useContext(AuthContext) || {};
  const canReadServices = permsReady && hasPermission('wellness_services', 'read');
  const canCreateServices = permsReady && hasPermission('wellness_services', 'write');
  const canUpdateServices = permsReady && hasPermission('wellness_services', 'update');
  const canManageServices = canCreateServices || canUpdateServices;
  const canViewMyPackages = permsReady && hasPermission('wellness_my_packages', 'read');
  const canViewPackageCatalog = permsReady && hasPermission('wellness_packages', 'read');
  // Customers use the service catalog's My Packages tab. The packages API
  // returns only plans assigned to their linked patient; staff manage offers
  // and patient progress from the dedicated Packages page.
  // A real customer is stamped `userType: 'CUSTOMER'` — the same test
  // GET /api/wellness/packages uses to decide what it hands back. Reading
  // `role === 'USER'` as "customer" swept in every doctor, nurse, telecaller
  // and receptionist, because staff are role USER / userType STAFF: they were
  // shown the customer catalog, complete with a Buy button.
  const isCustomer = userType === 'CUSTOMER' || user?.role === 'CUSTOMER';
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab') || 'catalog';
  const legacyPackageTab = ['packages', 'activepackages', 'activetreatments'].includes(requestedTab);
  const [tab, setTab] = useState(isCustomer && canViewMyPackages && requestedTab === 'packages' ? 'packages' : 'catalog');
  const [services, setServices] = useState([]);
  const [serviceTotal, setServiceTotal] = useState(0);
  const [servicePage, setServicePage] = useState(1);
  const [serviceSort, setServiceSort] = useState('default');
  const [serviceSearch, setServiceSearch] = useState('');
  const [serviceQuery, setServiceQuery] = useState('');
  const [loadingMoreServices, setLoadingMoreServices] = useState(false);
  const serviceRequestRef = useRef({ sequence: 0, loadingPage: null });
  const serviceSearchTimerRef = useRef(null);
  const [categories, setCategories] = useState([]);
  const [categorySearch, setCategorySearch] = useState('');
  const [categoryPage, setCategoryPage] = useState(0);
  const [categoryTotal, setCategoryTotal] = useState(0);
  const categoryRequestRef = useRef(0);
  const categoryLoadingRef = useRef(false);
  const categorySearchTimerRef = useRef(null);
  const [packages, setPackages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [packagesLoading, setPackagesLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [selectedService, setSelectedService] = useState(null);
  // When the modal's "Edit" button fires, we close the modal AND tell the
  // matching ServiceCard to flip into edit mode. The card watches this id
  // via a useEffect + clears it on consumption, so the next modal-edit
  // click works repeatedly.
  const [editRequestId, setEditRequestId] = useState(null);
  // #115: basePrice starts blank (not 0) so the placeholder shows and the
  // validity gate rejects submit until the user enters ≥ ₹1.
  const [form, setForm] = useState({ name: '', categoryIds: [], ticketTier: 'medium', basePrice: '', durationMin: 60, targetRadiusKm: 30, description: '', imageUrl: '', tax: '', isTaxIncluded: false });
  // Customer package checkout stays available in the customer-facing catalog.
  const { buy, buyingId } = usePackageCheckout({
    onPurchased: () => loadPackages({ quiet: true }),
    clinicName: tenant?.name || 'Wellness',
  });

  const load = useCallback(({ page = 1, append = false } = {}) => {
    const requestState = serviceRequestRef.current;
    if (append && requestState.loadingPage !== null) return Promise.resolve();
    const requestId = ++requestState.sequence;
    if (append) {
      requestState.loadingPage = page;
      setLoadingMoreServices(true);
    } else {
      requestState.loadingPage = null;
      setLoadingMoreServices(false);
      setLoading(true);
    }
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(SERVICE_PAGE_SIZE),
      sortBy: serviceSort,
    });
    if (serviceQuery) params.set('q', serviceQuery);
    return fetchApi(`/api/wellness/services?${params}`)
      .then((res) => {
        if (requestId !== requestState.sequence) return;
        const rows = Array.isArray(res) ? res : (Array.isArray(res?.data) ? res.data : []);
        setServices((current) => append ? [...current, ...rows] : rows);
        setServiceTotal(Array.isArray(res) ? res.length : (Number(res?.total) || 0));
        setServicePage(page);
      })
      .catch(() => {
        if (requestId === requestState.sequence && !append) {
          setServices([]);
          setServiceTotal(0);
        }
      })
      .finally(() => {
        if (append && requestState.loadingPage === page) requestState.loadingPage = null;
        if (requestId !== requestState.sequence) return;
        setLoading(false);
        setLoadingMoreServices(false);
      });
  }, [serviceQuery, serviceSort]);

  const loadMoreServices = useCallback(() => {
    if (loadingMoreServices || services.length >= serviceTotal) return;
    load({ page: servicePage + 1, append: true });
  }, [load, loadingMoreServices, servicePage, serviceTotal, services.length]);

  const loadCategories = (page = 1, q = '') => {
    if (page > 1 && categoryLoadingRef.current) return;
    const requestId = ++categoryRequestRef.current;
    categoryLoadingRef.current = true;
    setCategoriesLoading(true);
    const params = new URLSearchParams({ fields: 'summary', page: String(page), pageSize: '20' });
    if (q.trim()) params.set('q', q.trim());
    fetchApi(`/api/wellness/service-categories?${params}`)
      .then((res) => {
        if (requestId !== categoryRequestRef.current) return;
        const rows = Array.isArray(res?.data) ? res.data : [];
        setCategories((current) => page === 1 ? rows : [...current, ...rows]);
        setCategoryPage(page);
        setCategoryTotal(Number(res?.total) || 0);
      })
      .catch(() => { if (requestId === categoryRequestRef.current && page === 1) setCategories([]); })
      .finally(() => {
        if (requestId === categoryRequestRef.current) {
          categoryLoadingRef.current = false;
          setCategoriesLoading(false);
        }
      });
  };
  const searchCategories = (q) => {
    setCategorySearch(q);
    setCategories([]);
    setCategoryPage(0);
    setCategoriesLoading(true);
    categoryRequestRef.current += 1;
    clearTimeout(categorySearchTimerRef.current);
    categorySearchTimerRef.current = setTimeout(() => loadCategories(1, q), 250);
  };
  const searchServices = (q) => {
    setServiceSearch(q);
    clearTimeout(serviceSearchTimerRef.current);
    serviceSearchTimerRef.current = setTimeout(() => setServiceQuery(q.trim()), 250);
  };

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!isCustomer) return;
    if (!canViewMyPackages && tab === 'packages') setTab('catalog');
    if (canViewMyPackages && requestedTab === 'packages' && tab !== 'packages') setTab('packages');
  }, [canViewMyPackages, isCustomer, requestedTab, tab]);
  useEffect(() => () => {
    clearTimeout(categorySearchTimerRef.current);
    clearTimeout(serviceSearchTimerRef.current);
  }, []);

  // This is the customer-only My Packages view. The endpoint resolves the
  // signed-in user's linked patient and returns only their active or paused
  // treatment plans, even when a clinic assigned a private package.
  const loadPackages = ({ quiet = false } = {}) => {
    if (!quiet) setPackagesLoading(true);
    fetchApi('/api/wellness/packages?mine=true')
      .then((res) => setPackages(Array.isArray(res?.packages) ? res.packages : []))
      .catch(() => setPackages([]))
      .finally(() => setPackagesLoading(false));
  };

  useEffect(() => {
    if (isCustomer && canViewMyPackages && tab === 'packages') loadPackages();
  }, [tab, isCustomer, canViewMyPackages]);

  // Older customer bookmarks remain on the customer-facing package tab. A
  // staff user with only My Packages access is sent to the assigned-only page;
  // the clinic catalog page requires its separate wellness_packages grant.
  useEffect(() => {
    if (isCustomer || !legacyPackageTab) return;
    if (canViewMyPackages && !canViewPackageCatalog) {
      navigate('/wellness/my-packages', { replace: true });
      return;
    }
    const packageTab = requestedTab === 'packages' ? 'create' : 'patients';
    navigate(`/wellness/packages?tab=${packageTab}`, { replace: true });
  }, [canViewMyPackages, canViewPackageCatalog, isCustomer, legacyPackageTab, navigate, requestedTab]);
  const submit = async (e) => {
    e.preventDefault();
    try {
      // Use first category as primary categoryId for backend compatibility.
      // imageUrls is a JSON array column — backend stringifies for us when
      // we pass an array.
      const submitData = {
        ...form,
        categoryId: form.categoryIds?.[0] || null,
        imageUrls: form.imageUrl ? [form.imageUrl] : null,
      };
      delete submitData.imageUrl;
      await fetchApi('/api/wellness/services', { method: 'POST', body: JSON.stringify(submitData) });
      notify.success(`Service "${form.name}" created`);
      setShowAdd(false);
      setForm({ name: '', categoryIds: [], ticketTier: 'medium', basePrice: '', durationMin: 60, targetRadiusKm: 30, description: '', imageUrl: '', tax: '', isTaxIncluded: false });
      load();
    } catch (_err) { /* fetchApi already toasted */ }
  };

  return (
    <div style={{ padding: '2rem', animation: 'fadeIn 0.5s ease-out' }}>
      <DashboardBackLink />
      <PageHeader
        icon={Sparkles}
        title="Service catalog"
        description="Each service has a price, duration, and target marketing radius."
        inlineBadge={permsReady && !canManageServices ? (
          <span
            title="You can view services but can't make changes."
            style={{ fontSize: '0.7rem', padding: '0.2rem 0.55rem', borderRadius: 999, background: 'var(--subtle-bg)', color: 'var(--text-secondary)', border: '1px solid var(--border-color)', fontWeight: 500 }}
          >
            View only
          </span>
        ) : null}
      >
        {tab === 'catalog' && canReadServices && (
          <>
            {/* Issue #816: services CSV. No active filter, so we pass an empty
                filters object — the export reflects the same all-active view
                as the catalog tab. CsvImportExportToolbar wraps Import POST
                and the destructive backend hits services.write too, so it is
                gated alongside New service. */}
            <CsvImportExportToolbar entity="services" label="Services" formats={['csv', 'xlsx']} onImported={load} allowImport={canCreateServices} />
            {canCreateServices && (
              <button onClick={() => setShowAdd(!showAdd)} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.5rem 1rem', background: 'var(--primary-color, var(--accent-color))', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer' }}>
                <Plus size={16} /> {showAdd ? 'Cancel' : 'New service'}
              </button>
            )}
          </>
        )}
      </PageHeader>

      {isCustomer && canViewMyPackages && (
        <div
          style={{
            display: 'flex',
            gap: '0.5rem',
            marginBottom: '1.5rem',
            borderBottom: '1px solid rgba(255,255,255,0.06)',
          }}
        >
          <TabBtn active={tab === 'catalog'} onClick={() => setTab('catalog')} icon={Sparkles} label="Catalog" />
          <TabBtn active={tab === 'packages'} onClick={() => setTab('packages')} icon={Package} label="My Packages" />
        </div>
      )}
      {tab === 'catalog' && (
        <CatalogTab
          services={services}
          total={serviceTotal}
          loading={loading}
          loadingMore={loadingMoreServices}
          hasMore={services.length < serviceTotal}
          onLoadMore={loadMoreServices}
          serviceSearch={serviceSearch}
          onServiceSearch={searchServices}
          sortBy={serviceSort}
          onSortChange={setServiceSort}
          categories={categories}
          categoriesLoading={categoriesLoading}
          categorySearch={categorySearch}
          onCategorySearch={searchCategories}
          onOpenCategories={() => { if (categoryPage === 0) loadCategories(); }}
          onLoadMoreCategories={() => loadCategories(categoryPage + 1, categorySearch)}
          hasMoreCategories={categories.length < categoryTotal}
          showAdd={showAdd}
          form={form}
          setForm={setForm}
          submit={submit}
          onChanged={load}
          onOpenService={setSelectedService}
          editRequestId={editRequestId}
          clearEditRequest={() => setEditRequestId(null)}
        />
      )}

      {tab === 'packages' && isCustomer && canViewMyPackages && (
        <ActivePackagesTab
          // The API scopes this to the signed-in patient's current plans. Keep
          // the customer UI fail-closed if an older endpoint ever returns a
          // public catalog row without an assignment.
          packages={packages.filter((pkg) => pkg.ownedPlan)}
          loading={packagesLoading}
          readOnly
          onBuy={buy}
          buyingId={buyingId}
        />
      )}
      {selectedService && (
        <ServiceDetailModal
          service={selectedService}
          categories={categories}
          onClose={() => setSelectedService(null)}
          onEdit={(svc) => {
            setSelectedService(null);
            setEditRequestId(svc.id);
          }}
          onChanged={load}
        />
      )}
    </div>
  );
}
