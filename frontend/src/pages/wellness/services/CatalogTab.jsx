import { useCallback, useEffect, useRef } from 'react';
import { Search } from 'lucide-react';
import { usePermissions } from '../../../hooks/usePermissions';
import { useNotify } from '../../../utils/notify';
import { currencySymbol } from '../../../utils/money';
// #316: NumberInput strips the `<oldValue><newTyped>` concatenation artifact
// users hit when doing Ctrl+A → Delete → retype on number fields.
import { NumberInput } from '../../../utils/numberInput';
import { inputStyle, srOnly, TICKET_TIER_OPTIONS } from './shared';
import ServiceCard from './ServiceCard';
import MultiSelectDropdown from './MultiSelectDropdown';
import SingleSelectDropdown from './SingleSelectDropdown';
import ImageUploadField from './ImageUploadField';

export default function CatalogTab({ services, total, loading, loadingMore, hasMore, onLoadMore, serviceSearch, onServiceSearch, sortBy, onSortChange, categories, categoriesLoading, categorySearch, onCategorySearch, onOpenCategories, onLoadMoreCategories, hasMoreCategories, showAdd, form, setForm, submit, onChanged, onOpenService, editRequestId, clearEditRequest }) {
  const { hasPermission, isReady: permsReady } = usePermissions();
  const canCreateServices = permsReady && hasPermission('wellness_services', 'write');
  const notify = useNotify();
  // Sort selector — backend returns services in its default order (name
  // alphabetical). Newest/oldest sorting is sent to the backend so it applies
  // to the complete tenant catalog, not only the rows already loaded.
  const scrollRef = useRef(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [serviceSearch, sortBy]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loading) return;
    if (!hasMore || loadingMore) return;
    if (el.scrollHeight <= 0 || el.clientHeight <= 0) return;
    if (el.scrollHeight <= el.clientHeight + 8) {
      onLoadMore();
    }
  }, [loading, loadingMore, hasMore, services.length, onLoadMore]);

  const handleScroll = useCallback((e) => {
    const el = e.currentTarget;
    if (!el) return;
    const threshold = 72;
    const nearBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - threshold;
    if (!nearBottom) return;
    if (!hasMore || loadingMore) return;
    onLoadMore();
  }, [hasMore, loadingMore, onLoadMore]);

  return (
    <>
      {/* Visually-hidden section heading so screen readers see h1 -> h2 hierarchy
          before the per-service h3 cards (a11y: heading-order). */}
      <h2 style={srOnly}>Available services</h2>
      {showAdd && canCreateServices && (() => {
        // #115: visible labels for every field; basePrice must be > 0 before save.
        const fieldLabel = { display: 'block', fontSize: '0.7rem', fontWeight: 500, color: 'var(--text-secondary)', marginBottom: '0.25rem', textTransform: 'uppercase', letterSpacing: '0.04em' };
        // #115: ₹1 minimum is sensible for a clinic; reject 0/blank/negative
        // before the POST so users get a clear inline error instead of a
        // server-side 400 with no explanation.
        const priceNum = Number(form.basePrice);
        const validPrice = Number.isFinite(priceNum) && priceNum >= 1;
        const valid = !!form.name?.trim() && validPrice && Number(form.durationMin) > 0;
        const onSubmit = (e) => {
          if (!valid) {
            e.preventDefault();
            notify.error(`Please enter a service name, a base price of at least ${currencySymbol()}1, and a positive duration.`);
            return;
          }
          submit(e);
        };
        return (
          <form onSubmit={onSubmit} className="glass" style={{ padding: '1rem', marginBottom: '1rem', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
            <div>
              <label style={fieldLabel}>Service name <span style={{ color: '#ef4444' }}>*</span></label>
              <input placeholder="e.g. Hair Transplant" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={inputStyle} />
            </div>
            <div>
              <label style={fieldLabel}>Category</label>
              <MultiSelectDropdown
                categories={categories}
                categoriesLoading={categoriesLoading}
                search={categorySearch}
                onSearch={onCategorySearch}
                onOpen={onOpenCategories}
                onLoadMore={onLoadMoreCategories}
                hasMore={hasMoreCategories}
                selectedIds={form.categoryIds}
                onChange={(ids) => setForm({ ...form, categoryIds: ids })}
              />
            </div>
            <div>
              <label style={fieldLabel}>Ticket tier</label>
              <SingleSelectDropdown
                value={form.ticketTier}
                onChange={(v) => setForm({ ...form, ticketTier: v })}
                options={TICKET_TIER_OPTIONS}
              />
              {/* #364: explain tier semantics inline so the dropdown isn't a guessing game. */}
              <div style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '0.3rem', lineHeight: 1.4 }}>
                LOW = quick consult / under {currencySymbol()}2K · MED = standard treatment / {currencySymbol()}2K-{currencySymbol()}10K · HIGH = procedure / {currencySymbol()}10K+
              </div>
            </div>
            <div>
              <label style={fieldLabel}>Base price ({currencySymbol()}) <span style={{ color: '#ef4444' }}>*</span></label>
              <input type="number" min="1" step="1" placeholder="e.g. 5000" value={form.basePrice} onChange={(e) => setForm({ ...form, basePrice: parseFloat(e.target.value) || 0 })} style={inputStyle} />
            </div>
            <div>
              <label style={fieldLabel}>Tax rate (%)</label>
              <input type="number" min="0" max="100" step="0.01" placeholder="0" value={form.tax} onChange={(e) => setForm({ ...form, tax: e.target.value })} style={inputStyle} />
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.45rem', color: 'var(--text-secondary)', fontSize: '0.78rem', lineHeight: 1.2, cursor: 'pointer' }}>
                <input type="checkbox" style={{ margin: 0, flex: '0 0 auto' }} checked={!!form.isTaxIncluded} onChange={(e) => setForm({ ...form, isTaxIncluded: e.target.checked })} />
                <span>Price includes tax</span>
              </label>
            </div>
            <div>
              <label style={fieldLabel}>Duration (min)</label>
              {/* #316: NumberInput intercepts the Ctrl+A→Delete→retype concat bug.
                  We pass the raw string through to setForm so the input remains
                  fully controlled even mid-edit (no flicker back to the old value). */}
              <NumberInput min="1" placeholder="e.g. 60" value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: e.target.value === '' ? '' : (parseInt(e.target.value) || 30) })} style={inputStyle} />
            </div>
            <div>
              <label style={fieldLabel}>Marketing radius (km)</label>
              <input type="number" min="0" placeholder="blank = unlimited" value={form.targetRadiusKm || ''} onChange={(e) => setForm({ ...form, targetRadiusKm: e.target.value ? parseInt(e.target.value) : null })} style={inputStyle} />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={fieldLabel}>Service image</label>
              <ImageUploadField
                imageUrl={form.imageUrl}
                onChange={(url) => setForm({ ...form, imageUrl: url })}
              />
            </div>
            <div style={{ gridColumn: 'span 2', display: 'flex', alignItems: 'flex-end' }}>
              <button
                type="submit"
                disabled={!valid}
                title={!valid ? 'Name + base price > 0 are required' : ''}
                style={{
                  padding: '0.55rem 1rem',
                  background: valid ? 'var(--success-color)' : 'rgba(107,114,128,0.3)',
                  color: '#fff', border: 'none', borderRadius: 8,
                  cursor: valid ? 'pointer' : 'not-allowed',
                  opacity: valid ? 1 : 0.6,
                  width: '100%',
                }}
              >
                Save
              </button>
            </div>
          </form>
        );
      })()}

      {loading && <div>Loading…</div>}

      <div
        className="glass"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '0.75rem',
          padding: '1rem',
          minHeight: 0,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            flexWrap: 'wrap',
          }}
        >
          <label
            style={{
              position: 'relative',
              display: 'flex',
              alignItems: 'center',
              width: 'min(100%, 22rem)',
              minWidth: 'min(100%, 14rem)',
            }}
          >
            <Search
              size={16}
              aria-hidden="true"
              style={{ position: 'absolute', left: '0.7rem', color: 'var(--text-secondary)', pointerEvents: 'none' }}
            />
            <input
              type="search"
              aria-label="Search services"
              placeholder="Search services, categories, or descriptions..."
              value={serviceSearch}
              onChange={(e) => onServiceSearch(e.target.value)}
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '0.55rem 0.75rem 0.55rem 2.2rem',
                background: 'var(--surface-color)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-color)',
                borderRadius: 8,
                fontSize: '0.85rem',
                outline: 'none',
              }}
            />
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <label
              htmlFor="services-sort"
              style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}
            >
              Sort by
            </label>
            <select
              id="services-sort"
              value={sortBy}
              onChange={(e) => onSortChange(e.target.value)}
              aria-label="Sort services"
              style={{
                padding: '0.4rem 0.7rem',
                background: 'var(--surface-color)',
                color: 'var(--text-primary)',
                border: '1px solid var(--border-color)',
                borderRadius: 8,
                fontSize: '0.85rem',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="default" style={{ background: 'var(--bg-color)', color: 'var(--text-primary)' }}>Default</option>
              <option value="newest" style={{ background: 'var(--bg-color)', color: 'var(--text-primary)' }}>Newest first</option>
              <option value="oldest" style={{ background: 'var(--bg-color)', color: 'var(--text-primary)' }}>Oldest first</option>
            </select>
          </div>
        </div>

        <div
          ref={scrollRef}
          data-testid="services-catalog-scroll"
          onScroll={handleScroll}
          style={{
            display: 'block',
            maxHeight: 'calc(100dvh - 280px)',
            overflowY: 'auto',
            overflowX: 'hidden',
            paddingRight: '0.25rem',
            scrollbarWidth: 'thin',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: '1rem' }}>
            {services.map((s) => (
              <ServiceCard
                key={s.id}
                service={s}
                onChanged={onChanged}
                onOpen={onOpenService}
                editRequested={editRequestId === s.id}
                onEditConsumed={clearEditRequest}
              />
            ))}
          </div>

          {!loading && services.length === 0 && (
            <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-secondary)', fontSize: '0.9rem' }}>
              {serviceSearch.trim()
                ? `No services match “${serviceSearch.trim()}”.`
                : 'No services available.'}
            </div>
          )}

          {!loading && hasMore && (
            <div
              data-testid="services-scroll-sentinel"
              aria-hidden="true"
              style={{ height: 1 }}
            />
          )}
          {!loading && services.length > 0 && (
            <div style={{ textAlign: 'center', padding: '0.75rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
              {loadingMore ? 'Loading more…' : `Showing ${services.length} of ${total}`}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
