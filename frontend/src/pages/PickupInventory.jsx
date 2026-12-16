import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Pencil, Plus, Power, PowerOff, RefreshCw, Save, Search, X } from 'lucide-react';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { formatGenericCrmDateTime } from '../utils/date';
import ResizableTableHeader from '../components/ResizableTableHeader';
import AddressAutocomplete from '../components/AddressAutocomplete';
import InventorySpreadsheetImport from '../components/InventorySpreadsheetImport';
import useResizableColumnWidths from '../utils/useResizableColumnWidths';
import { googleMapsCoordinateUrl, googleMapsPlaceUrl, googleMapsSearchUrl, openPreciseGoogleMap } from '../utils/googleMaps';
import './PickupInventory.css';
import PageHeaderInfo from '../components/PageHeaderInfo';
import { AuthContext } from '../App';

const PICKUP_INVENTORY_COLUMNS = [
  { label: 'S.No.', width: 80, minWidth: 70 },
  { label: 'Pickup location', width: 160, minWidth: 120 },
  { label: 'Pickup address', width: 285, minWidth: 180 },
  { label: 'Assigned', width: 90, minWidth: 80 },
  { label: 'Maximum limit', width: 180, minWidth: 145 },
  { label: 'Created at', width: 140, minWidth: 120 },
  { label: 'Updated at', width: 140, minWidth: 120 },
  { label: 'Status', width: 100, minWidth: 90 },
  { label: 'Actions', width: 190, minWidth: 180 },
];

const PICKUP_IMPORT_COLUMNS = [
  { key: 'name', header: 'Location name' },
  { key: 'address', header: 'Address' },
  { key: 'googleMapsLink', header: 'Google Maps link' },
  { key: 'maxAssignments', header: 'Maximum assignments' },
];

const PICKUP_IMPORT_EXAMPLE = {
  name: 'North Gate',
  address: '10 Market Road, Bengaluru',
  googleMapsLink: 'https://maps.google.com/?q=12.9716,77.5946',
  maxAssignments: '25',
};

function mapsUrl(location) {
  return location.googleMapsLink
    || googleMapsSearchUrl(location.address);
}

/* function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
} */

export default function PickupInventory() {
  const { tenant } = useContext(AuthContext);
  const isGeneric = (tenant?.vertical || 'generic') === 'generic';
  const notify = useNotify();
  const [locations, setLocations] = useState([]);
  const [limits, setLimits] = useState({});
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const loadedRef = useRef(false);
  const [error, setError] = useState('');
  const [savingId, setSavingId] = useState(null);
  const [addingLocation, setAddingLocation] = useState(false);
  const [savingLocation, setSavingLocation] = useState(false);
  const [newLocation, setNewLocation] = useState({ name: '', address: '', googleMapsLink: '', maxAssignments: '' });
  const [editingLocation, setEditingLocation] = useState(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [changingStatusId, setChangingStatusId] = useState(null);
  const { columnWidths, resizeColumn, tableMinWidth } = useResizableColumnWidths(
    PICKUP_INVENTORY_COLUMNS,
    'pickup-inventory-column-widths',
  );
  const gridTemplateColumns = columnWidths.map((width) => `${((width / tableMinWidth) * 100).toFixed(4)}%`).join(' ');

  const load = useCallback(async () => {
    const initialLoad = !loadedRef.current;
    if (initialLoad) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const response = await fetchApi('/api/pickup-plot-inventory');
      const rows = Array.isArray(response?.pickupLocations) ? response.pickupLocations : [];
      setLocations(rows);
      setLimits(Object.fromEntries(rows.map((row) => [row.id, row.maxAssignments ?? ''])));
      loadedRef.current = true;
    } catch (loadError) {
      setError(loadError?.message || 'Could not load pickup inventory.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filteredLocations = useMemo(() => {
    const query = search.trim().toLowerCase();
    return locations.filter((location) => {
      const matchesSearch = !query || [location.name, location.address]
        .some((value) => String(value || '').toLowerCase().includes(query));
      const isActive = location.isActive !== false;
      const matchesStatus = statusFilter === 'all'
        || (statusFilter === 'active' && isActive)
        || (statusFilter === 'inactive' && !isActive);
      return matchesSearch && matchesStatus;
    });
  }, [locations, search, statusFilter]);

  const clearFilters = () => {
    setSearch('');
    setStatusFilter('all');
  };

  const saveLimit = async (location) => {
    const rawLimit = limits[location.id];
    const maxAssignments = rawLimit === '' ? null : Number(rawLimit);
    if (maxAssignments !== null && (!Number.isInteger(maxAssignments) || maxAssignments <= 0)) {
      notify.error('Maximum assignments must be a positive whole number.');
      return;
    }
    setSavingId(location.id);
    try {
      const updated = await fetchApi(`/api/pickup-plot-inventory/locations/${location.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: location.name,
          address: location.address,
          googleMapsLink: location.googleMapsLink || '',
          notes: location.notes || '',
          isActive: location.isActive !== false,
          maxAssignments,
        }),
      });
      setLocations((current) => current.map((row) => (
        row.id === location.id ? { ...row, ...updated, assignedCount: row.assignedCount ?? row.plotCount ?? 0 } : row
      )));
      notify.success('Pickup location limit updated.');
    } catch (saveError) {
      notify.error(saveError?.message || 'Could not update the pickup location limit.');
    } finally {
      setSavingId(null);
    }
  };

  const openAddLocation = () => {
    setNewLocation({ name: '', address: '', googleMapsLink: '', maxAssignments: '' });
    setAddingLocation(true);
  };

  const saveNewLocation = async (event) => {
    event.preventDefault();
    const name = newLocation.name.trim();
    const address = newLocation.address.trim();
    const rawLimit = newLocation.maxAssignments;
    const maxAssignments = rawLimit === '' ? null : Number(rawLimit);
    if (!name) return notify.error('Enter a pickup location name.');
    if (address.length < 5) return notify.error('Enter a valid pickup address.');
    if (maxAssignments !== null && (!Number.isInteger(maxAssignments) || maxAssignments <= 0)) {
      return notify.error('Maximum assignments must be a positive whole number.');
    }
    setSavingLocation(true);
    try {
      await fetchApi('/api/pickup-plot-inventory/locations', {
        method: 'POST',
        body: JSON.stringify({
          name,
          address,
          googleMapsLink: newLocation.googleMapsLink,
          maxAssignments,
          notes: '',
          isActive: true,
        }),
      });
      notify.success('Pickup location added.');
      setAddingLocation(false);
      await load();
    } catch (saveError) {
      notify.error(saveError?.message || 'Could not add the pickup location.');
    } finally {
      setSavingLocation(false);
    }
  };

  const openEditLocation = (location) => {
    setEditingLocation({
      ...location,
      name: location.name || '',
      address: location.address || '',
      googleMapsLink: location.googleMapsLink || '',
    });
  };

  const saveEditedLocation = async (event) => {
    event.preventDefault();
    const name = editingLocation.name.trim();
    const address = editingLocation.address.trim();
    if (!name) return notify.error('Enter a pickup location name.');
    if (address.length < 5) return notify.error('Enter a valid pickup address.');

    setSavingEdit(true);
    try {
      const updated = await fetchApi(`/api/pickup-plot-inventory/locations/${editingLocation.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          address,
          googleMapsLink: editingLocation.googleMapsLink || '',
          maxAssignments: editingLocation.maxAssignments ?? null,
          notes: editingLocation.notes || '',
          isActive: editingLocation.isActive !== false,
        }),
      });
      setLocations((current) => current.map((location) => (
        location.id === editingLocation.id ? { ...location, ...updated } : location
      )));
      notify.success('Pickup location updated.');
      setEditingLocation(null);
    } catch (saveError) {
      notify.error(saveError?.message || 'Could not update the pickup location.');
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleLocationStatus = async (location) => {
    const isActive = location.isActive === false;
    setChangingStatusId(location.id);
    try {
      const updated = await fetchApi(`/api/pickup-plot-inventory/locations/${location.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive }),
      });
      setLocations((current) => current.map((row) => (
        row.id === location.id ? { ...row, ...updated, isActive } : row
      )));
      notify.success(`Pickup location ${isActive ? 'activated' : 'disabled'}.`);
    } catch (statusError) {
      notify.error(statusError?.message || 'Could not change the pickup location status.');
    } finally {
      setChangingStatusId(null);
    }
  };

  return (
    <div className="pickup-inventory-page" data-testid="pickup-inventory-page" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', boxSizing: 'border-box', padding: '2rem' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16, marginBottom: '1rem' }}>
        <div>
          <h1 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}><MapPin size={28} /> Pickup Inventory<PageHeaderInfo popover description="Track pickup-address capacity, assignments, dates, and map locations." /></h1>
        </div>
        <div className="pickup-inventory-controls" style={{ display: 'flex', gap: 8, flex: '1 1 620px', maxWidth: 900, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
          <label style={{ position: 'relative', flex: '1 1 240px', minWidth: 220 }}>
            <Search size={16} aria-hidden="true" style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }} />
            <input className="input-field" type="search" aria-label="Search pickup inventory" placeholder="Search pickup locations..." value={search} onChange={(event) => setSearch(event.target.value)} style={{ width: '100%', height: 44, boxSizing: 'border-box', paddingLeft: 36 }} />
          </label>
          <label style={{ flex: '0 0 150px' }}>
            <select
              className="input-field"
              aria-label="Filter pickup locations by status"
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value)}
              style={{ width: '100%', height: 44, boxSizing: 'border-box' }}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
          <button type="button" className="btn-secondary pickup-inventory-refresh" onClick={load} disabled={loading} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap' }}><RefreshCw size={15} /> Refresh</button>
          <InventorySpreadsheetImport
            entityLabel="pickup locations"
            endpoint="/api/pickup-plot-inventory/locations/import"
            templateBaseName="pickup-locations-import-template"
            sheetName="Pickup locations"
            columns={PICKUP_IMPORT_COLUMNS}
            example={PICKUP_IMPORT_EXAMPLE}
            onImported={async (result) => {
              notify.success(`Import complete: ${result.created || 0} created, ${result.updated || 0} updated.`);
              await load();
            }}
          />
          <button type="button" className="btn-primary pickup-inventory-add" onClick={openAddLocation} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap' }}><Plus size={15} /> Add Pickup Location</button>
        </div>
      </header>

      {error && <div role="alert" className="card" style={{ padding: '1rem', color: 'var(--danger-color, #dc2626)' }}>{error}</div>}
      {(!error || loadedRef.current) && <div
          className="card pickup-plot-table-scroll pickup-plot-table-body-scroll"
          data-testid="pickup-inventory-table-scroll"
          style={{
            flex: '0 0 auto', minHeight: 0, maxHeight: 'calc(100vh - 260px)', width: '100%', maxWidth: '100%',
            overflowX: 'auto', overflowY: 'auto', padding: 0, boxSizing: 'border-box',
            scrollbarGutter: 'stable', overscrollBehavior: 'contain',
          }}
        >
          {refreshing && <div className="pickup-module-refresh-status" role="status">Refreshing data…</div>}
          {(!error || loadedRef.current) && <div data-testid="pickup-inventory-table-width" style={{ width: tableMinWidth, minWidth: '100%' }}>
          <table className="pickup-plot-leads-table pickup-plot-resizable-table pickup-plot-no-row-hover" style={{ display: 'block', width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: 0 }}>
            <colgroup>{columnWidths.map((width, index) => <col key={PICKUP_INVENTORY_COLUMNS[index].label} style={{ width }} />)}</colgroup>
            <thead style={{ display: 'block', width: '100%' }}><tr style={{ display: 'grid', gridTemplateColumns, width: '100%', paddingRight: 8, boxSizing: 'border-box' }}>{PICKUP_INVENTORY_COLUMNS.map((column, index) => (
              <ResizableTableHeader
                key={column.label}
                label={column.label}
                width={columnWidths[index]}
                minWidth={column.minWidth}
                fluid
                onResize={(width) => resizeColumn(index, width)}
                style={headerStyle}
              >
                {column.label}
              </ResizableTableHeader>
            ))}</tr></thead>
            <tbody style={{ display: 'block', width: '100%', maxHeight: 'calc(100vh - 304px)', overflowY: 'auto', overflowX: 'hidden', scrollbarGutter: 'stable' }}>
              {filteredLocations.map((location, index) => {
                const assignedCount = Number(location.assignedCount ?? location.plotCount ?? 0);
                return <tr key={location.id} style={{ display: 'grid', gridTemplateColumns, width: '100%' }}>
                  <td style={{ ...cellStyle, width: 'auto' }}>{index + 1}</td>
                  <td style={{ ...cellStyle, width: 'auto' }}><strong>{location.name}</strong></td>
                  <td style={{ ...cellStyle, width: 'auto', minWidth: 0 }}>
                    <a
                      href={mapsUrl(location)}
                      onClick={(event) => { void openPreciseGoogleMap(event, location); }}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open pickup address for ${location.name} in Google Maps`}
                      title="Open pickup address in Google Maps"
                      className="pickup-inventory-address-link"
                    >
                      <MapPin size={16} aria-hidden="true" style={{ flex: '0 0 auto', marginTop: 2, color: 'var(--primary-color, var(--accent-color))' }} />
                      <span style={{ overflowWrap: 'anywhere' }}>{location.address}</span>
                    </a>
                  </td>
                  <td style={{ ...cellStyle, width: 'auto' }}><strong>{assignedCount} plot{assignedCount === 1 ? '' : 's'}</strong></td>
                  <td style={{ ...cellStyle, width: 'auto' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input className="input-field" aria-label={`Maximum assignments for ${location.name}`} type="number" min="1" step="1" placeholder="No limit" value={limits[location.id] ?? ''} onChange={(event) => setLimits((current) => ({ ...current, [location.id]: event.target.value }))} style={{ width: 105 }} />
                      <button type="button" className="btn-secondary" aria-label={`Save maximum assignments for ${location.name}`} disabled={savingId === location.id} onClick={() => saveLimit(location)}><Save size={14} /></button>
                    </div>
                  </td>
                  <td style={{ ...cellStyle, width: 'auto' }}>{formatGenericCrmDateTime(location.createdAt)}</td>
                  <td style={{ ...cellStyle, width: 'auto' }}>{formatGenericCrmDateTime(location.updatedAt)}</td>
                  <td className="pickup-inventory-status-cell" style={{ ...cellStyle, width: 'auto' }}>
                    <span className={`pickup-inventory-status-badge ${location.isActive === false ? 'is-inactive' : 'is-active'}`}>
                      <span aria-hidden="true" />
                      {location.isActive === false ? 'Inactive' : 'Active'}
                    </span>
                  </td>
                  <td className="pickup-inventory-actions-cell" style={{ ...cellStyle, width: 'auto' }}>
                    <div className="pickup-inventory-actions">
                      <button
                        type="button"
                        className="pickup-inventory-action pickup-inventory-action--edit"
                        aria-label={`Edit ${location.name}`}
                        title="Edit pickup location"
                        onClick={() => openEditLocation(location)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        className={`pickup-inventory-action ${location.isActive === false ? 'pickup-inventory-action--activate' : 'pickup-inventory-action--disable'}`}
                        aria-label={`${location.isActive === false ? 'Activate' : 'Disable'} ${location.name}`}
                        title={location.isActive === false ? 'Activate pickup location' : 'Disable pickup location'}
                        disabled={changingStatusId === location.id}
                        onClick={() => toggleLocationStatus(location)}
                      >
                        {location.isActive === false ? <Power size={14} aria-hidden="true" /> : <PowerOff size={14} aria-hidden="true" />}
                        <span>{changingStatusId === location.id ? 'Updating...' : location.isActive === false ? 'Activate' : 'Disable'}</span>
                      </button>
                    </div>
                  </td>
                </tr>;
              })}
              {loading && !loadedRef.current && <tr style={{ display: 'grid', gridTemplateColumns, width: '100%' }}><td style={{ gridColumn: '1 / -1', padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading pickup inventory…</td></tr>}
              {!loading && filteredLocations.length === 0 && <tr style={{ display: 'grid', gridTemplateColumns, width: '100%' }}>
                <td className="pickup-inventory-empty-cell" style={{ gridColumn: '1 / -1' }}>
                  <div className="pickup-inventory-empty-state" data-testid="pickup-inventory-empty-state">
                    <div className="pickup-inventory-empty-icon" aria-hidden="true"><MapPin size={25} /></div>
                    <div className="pickup-inventory-empty-copy">
                      <h2>{locations.length === 0 ? 'No pickup locations yet' : 'No pickup locations found.'}</h2>
                      <p>{locations.length === 0
                        ? 'Add your first pickup point to start assigning plots, tracking capacity, and opening directions from one place.'
                        : 'Try a different search term or reset the status filter to see more pickup locations.'}</p>
                    </div>
                    <div className="pickup-inventory-empty-actions">
                      {locations.length === 0
                        ? <button type="button" className="btn-primary" onClick={openAddLocation}><Plus size={15} /> Add pickup location</button>
                        : <button type="button" className="btn-secondary" onClick={clearFilters}><RefreshCw size={14} /> Clear filters</button>}
                    </div>
                  </div>
                </td>
              </tr>}
            </tbody>
          </table>
          </div>}
        </div>}

      {addingLocation && (
        <div role="presentation" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.48)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <form role="dialog" aria-modal="true" aria-labelledby="add-pickup-location-title" className={`card pickup-inventory-location-modal${isGeneric ? ' pickup-inventory-location-modal--generic' : ''}`} onSubmit={saveNewLocation} style={{ width: 'min(560px, 100%)', padding: '1.25rem', opacity: 1, background: 'var(--popover-bg, #fff)', backdropFilter: 'none' }}>
            <div className="pickup-inventory-location-modal__header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <h2 id="add-pickup-location-title" style={{ margin: 0, fontSize: '1.2rem' }}>Add pickup location</h2>
              <button type="button" className="btn-secondary" aria-label="Close add pickup location" onClick={() => setAddingLocation(false)} style={{ padding: '.4rem' }}><X size={17} /></button>
            </div>
            <div className="pickup-inventory-location-modal__body" style={{ display: 'grid', gap: 14, marginTop: 18 }}>
              <label style={{ display: 'grid', gap: 6, fontSize: '.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Location name *
                <input className="input-field" aria-label="Location name *" required maxLength={150} value={newLocation.name} onChange={(event) => setNewLocation((current) => ({ ...current, name: event.target.value }))} placeholder="e.g. Bangalore Palace" />
              </label>
              <AddressAutocomplete
                provider="google"
                label="Pickup address *"
                required
                placeholder="Start typing a pickup location address..."
                value={newLocation.address}
                onChange={(address) => setNewLocation((current) => ({ ...current, address, googleMapsLink: '' }))}
                onSelect={(suggestion) => setNewLocation((current) => ({
                  ...current,
                  googleMapsLink: suggestion.place_id
                    ? googleMapsPlaceUrl(suggestion.place_id, suggestion.display_name)
                    : googleMapsCoordinateUrl(suggestion.lat, suggestion.lng),
                }))}
              />
              <label style={{ display: 'grid', gap: 6, fontSize: '.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Maximum assignments
                <input className="input-field" aria-label="Maximum assignments" type="number" min="1" step="1" placeholder="No limit" value={newLocation.maxAssignments} onChange={(event) => setNewLocation((current) => ({ ...current, maxAssignments: event.target.value }))} />
              </label>
            </div>
            <div className="pickup-inventory-location-modal__footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button type="button" className="btn-secondary" onClick={() => setAddingLocation(false)}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={savingLocation}>{savingLocation ? 'Saving…' : 'Add location'}</button>
            </div>
          </form>
        </div>
      )}

      {editingLocation && (
        <div role="presentation" style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,.48)', display: 'grid', placeItems: 'center', padding: 16 }}>
          <form role="dialog" aria-modal="true" aria-labelledby="edit-pickup-location-title" className={`card pickup-inventory-location-modal${isGeneric ? ' pickup-inventory-edit-modal--generic' : ''}`} onSubmit={saveEditedLocation} style={{ width: 'min(560px, 100%)', padding: '1.25rem', opacity: 1, background: 'var(--popover-bg, #fff)', backdropFilter: 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div>
                <h2 id="edit-pickup-location-title" style={{ margin: 0, fontSize: '1.2rem' }}>Edit pickup location</h2>
                <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: '.82rem' }}>Update the display name or mapped pickup address.</p>
              </div>
              <button type="button" className="btn-secondary" aria-label="Close edit pickup location" onClick={() => setEditingLocation(null)} disabled={savingEdit} style={{ padding: '.4rem' }}><X size={17} /></button>
            </div>
            <div style={{ display: 'grid', gap: 14, marginTop: 18 }}>
              <label style={{ display: 'grid', gap: 6, fontSize: '.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Location name *
                <input className="input-field" aria-label="Edit location name *" required maxLength={150} value={editingLocation.name} onChange={(event) => setEditingLocation((current) => ({ ...current, name: event.target.value }))} />
              </label>
              <AddressAutocomplete
                provider="google"
                label="Edit pickup address *"
                required
                placeholder="Start typing a pickup location address..."
                value={editingLocation.address}
                onChange={(address) => setEditingLocation((current) => ({ ...current, address, googleMapsLink: '' }))}
                onSelect={(suggestion) => setEditingLocation((current) => ({
                  ...current,
                  googleMapsLink: suggestion.place_id
                    ? googleMapsPlaceUrl(suggestion.place_id, suggestion.display_name)
                    : googleMapsCoordinateUrl(suggestion.lat, suggestion.lng),
                }))}
              />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
              <button type="button" className="btn-secondary" onClick={() => setEditingLocation(null)} disabled={savingEdit}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={savingEdit}>{savingEdit ? 'Saving…' : 'Save changes'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

const headerStyle = { position: 'sticky', top: 0, zIndex: 1, padding: '0.8rem', textAlign: 'left', whiteSpace: 'nowrap', color: 'var(--text-primary)', background: 'var(--popover-bg, var(--modal-bg, var(--surface-color)))', borderRight: '1px solid var(--border-color)', borderBottom: '1px solid var(--border-color)', boxShadow: '0 1px 0 var(--border-color)', boxSizing: 'border-box', fontSize: '0.78rem' };
const cellStyle = { padding: '0.85rem', verticalAlign: 'middle', borderRight: '1px solid var(--border-color)', borderBottom: '1px solid var(--border-color)', overflowWrap: 'anywhere', boxSizing: 'border-box' };
