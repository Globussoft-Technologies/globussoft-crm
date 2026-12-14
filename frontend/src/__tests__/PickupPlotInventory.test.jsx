import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthContext } from '../App';
import PickupPlotInventory from '../pages/PickupPlotInventory';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({ fetchApi: (...args) => fetchApiMock(...args) }));

const geocodeSuggestMock = vi.fn();
const googleAddressSuggestMock = vi.fn();
vi.mock('../lib/geocoder', () => ({
  geocodeSuggest: (...args) => geocodeSuggestMock(...args),
  googleAddressSuggest: (...args) => googleAddressSuggestMock(...args),
}));

const notify = { success: vi.fn(), error: vi.fn(), info: vi.fn(), confirm: vi.fn() };
vi.mock('../utils/notify', () => ({ useNotify: () => notify }));
vi.mock('../components/PlotBoundaryMap', () => ({
  default: ({ editable, boundary = [], onChange }) => (
    <div data-testid={editable ? 'boundary-editor' : 'boundary-viewer'}>
      <span>{boundary.length} GPS points</span>
      {editable && <button type="button" onClick={() => onChange([
        { latitude: 12.935, longitude: 77.61 },
        { latitude: 12.935, longitude: 77.6101 },
        { latitude: 12.9351, longitude: 77.6101 },
      ])}>Draw test boundary</button>}
    </div>
  ),
}));

const inventory = {
  pickupLocations: [{
    id: 1, name: 'North Gate', address: '10 Market Road',
    googleMapsLink: 'https://maps.google.com/?q=12,77', isActive: true, plotCount: 2,
  }],
  plots: [{
    id: 9, name: 'Plot A-9', plotNumber: 'A-9', block: 'A', address: '25 Lake Road',
    area: '1200', areaUnit: 'SQ_FT', price: '250000', roadWidth: '30 ft', facing: 'EAST',
    propertyType: 'RESIDENTIAL', availability: 'AVAILABLE', isActive: true,
  }],
  summary: { activeLocations: 1, totalPlots: 1, availablePlots: 1, reservedPlots: 0, soldPlots: 0 },
};

function renderPage() {
  return render(
    <AuthContext.Provider value={{ tenant: { vertical: 'generic', locale: 'en-IN', defaultCurrency: 'INR' } }}>
      <PickupPlotInventory />
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  window.localStorage.removeItem('plot-inventory-column-widths');
  fetchApiMock.mockReset();
  fetchApiMock.mockImplementation((url, options) => {
    if (url === '/api/pickup-plot-inventory' && !options) return Promise.resolve(inventory);
    return Promise.resolve({});
  });
  geocodeSuggestMock.mockReset();
  geocodeSuggestMock.mockResolvedValue([]);
  googleAddressSuggestMock.mockReset();
  googleAddressSuggestMock.mockResolvedValue([]);
  Object.values(notify).forEach((mock) => mock.mockReset());
  notify.confirm.mockResolvedValue(true);
});

describe('<PickupPlotInventory />', () => {
  it('shows a retry error instead of a misleading empty inventory when loading fails', async () => {
    fetchApiMock.mockRejectedValueOnce(new Error('Database schema is unavailable'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Inventory could not be loaded.');
    expect(screen.queryByText('No pickup locations yet.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Plot A-9')).toBeInTheDocument();
  });

  it('loads the plots and sites inventory without the pickup-locations page', async () => {
    renderPage();
    expect(await screen.findByText('Plot A-9')).toBeInTheDocument();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/pickup-plot-inventory');
    expect(screen.getByRole('heading', { name: 'Plot & Site Inventory' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Pickup Locations/i })).toBeNull();
    expect(screen.queryByText('No pickup locations yet.')).toBeNull();
    expect(screen.getByRole('button', { name: /Add Plot \/ Site/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter by status' })).not.toHaveStyle({ height: '26px' });
    expect(screen.getByRole('searchbox', { name: 'Search plots and sites' })).toHaveStyle({ height: '44px', boxSizing: 'border-box' });
    expect(screen.getByRole('button', { name: /Add Plot \/ Site/i })).toHaveStyle({ minHeight: '44px', alignItems: 'center' });
    expect(screen.queryByText('Total active plots/sites')).not.toBeInTheDocument();
  });

  it('keeps the empty state in the visible viewport instead of the wide table body', async () => {
    fetchApiMock.mockResolvedValueOnce({ ...inventory, plots: [] });
    renderPage();

    const emptyState = await screen.findByTestId('plot-inventory-empty-state');

    expect(emptyState.closest('table')).toBeNull();
    expect(emptyState.parentElement).toHaveClass('pickup-plot-empty-viewport');
    expect(screen.getByRole('columnheader', { name: 'Plot / Site' })).toBeInTheDocument();
  });

  it('shows linked plots and sites inventory data', async () => {
    renderPage();
    expect(await screen.findByText('Plot A-9')).toBeInTheDocument();
    expect(screen.getByText('25 Lake Road')).toBeInTheDocument();
    expect(screen.getByText('Area: 1,200 sq ft')).toBeInTheDocument();
    expect(screen.getAllByText('1,200 sq ft')).toHaveLength(1);
    expect(screen.getByRole('columnheader', { name: 'Plot number' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Block' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Road width' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Facing' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Type' })).toBeInTheDocument();
    expect(screen.getByText('30 ft')).toBeInTheDocument();
    expect(screen.getByText('EAST')).toBeInTheDocument();
    expect(screen.getByText('RESIDENTIAL')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show Plot A-9 address on Google Maps' })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=Plot%20A-9%2C%2025%20Lake%20Road',
    );
    expect(screen.getByTestId('pickup-plot-inventory-page')).toHaveStyle({
      display: 'flex', height: '100%', minHeight: '0', overflow: 'hidden',
    });
    expect(screen.getByTestId('plot-inventory-table')).toHaveClass('pickup-plot-table-scroll', 'pickup-plot-table-body-scroll');
    expect(screen.getByTestId('plot-inventory-table')).toHaveStyle({
      flex: '0 0 auto', minHeight: '0', maxHeight: 'calc(100vh - 260px)', width: '100%', maxWidth: '100%',
      overflowX: 'auto', overflowY: 'hidden',
    });
    expect(screen.getByTestId('plot-inventory-table-width')).toHaveStyle({ width: '2400px', minWidth: '100%' });
    expect(screen.getByRole('table')).toHaveStyle({ width: '100%', height: 'auto' });
    expect(screen.getByRole('columnheader', { name: 'S.No.' })).toBeInTheDocument();
    const stickyHeader = screen.getByRole('columnheader', { name: 'Plot / Site' });
    expect(stickyHeader).toHaveStyle({
      position: 'sticky', top: '0px', zIndex: '1',
    });
    expect(stickyHeader).toHaveStyle({ color: 'var(--text-primary)', background: 'var(--popover-bg, var(--modal-bg, var(--surface-color)))' });
    expect(screen.getByRole('table')).toHaveStyle({ display: 'block', overflow: 'visible', width: '100%', tableLayout: 'fixed', borderCollapse: 'separate', borderSpacing: '0px' });

    const resizeHandle = screen.getByRole('separator', { name: 'Resize Plot / Site column' });
    fireEvent.mouseDown(resizeHandle, { button: 0, clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 150 });
    fireEvent.mouseUp(window);
    expect(screen.getByRole('table').querySelectorAll('col')[1]).toHaveStyle({ width: '235px' });
  });

  it('shows all pickup locations in a fixed-height scrollable cell without a selector', async () => {
    fetchApiMock.mockResolvedValueOnce({
      ...inventory,
      plots: [{
        ...inventory.plots[0],
        pickupLocations: [
          { id: 1, name: 'North Gate', address: '10 Market Road' },
          { id: 2, name: 'South Gate', address: '22 Garden Road' },
        ],
      }],
    });
    renderPage();
    await screen.findByText('Plot A-9');

    expect(screen.queryByRole('combobox', { name: 'Select pickup location for Plot A-9' })).toBeNull();
    expect(screen.getByLabelText('Pickup locations for Plot A-9')).toHaveStyle({ maxHeight: '104px', overflowY: 'auto' });
    expect(screen.getByRole('link', { name: 'Open North Gate pickup location in Google Maps' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open South Gate pickup location in Google Maps' })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=22%20Garden%20Road',
    );
  });

  it('does not create an external map link when a plot has no stored address', async () => {
    fetchApiMock.mockResolvedValueOnce({
      ...inventory,
      plots: [{ ...inventory.plots[0], address: '' }],
    });
    renderPage();
    await screen.findByText('Plot A-9');

    expect(screen.getByLabelText('No address available')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Google Maps/i })).toBeNull();
  });

  it('filters plots by text, status, and availability', async () => {
    fetchApiMock.mockResolvedValueOnce({
      ...inventory,
      plots: [
        ...inventory.plots,
        { id: 10, name: 'Garden Plot', address: '99 Garden Road', area: '800 sq ft', price: '150000', availability: 'SOLD', isActive: false },
      ],
    });
    renderPage();
    expect(await screen.findByText('Plot A-9')).toBeInTheDocument();
    expect(screen.getByText('Garden Plot')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search plots and sites' }), { target: { value: 'Garden Road' } });
    expect(screen.queryByText('Plot A-9')).toBeNull();
    expect(screen.getByText('Garden Plot')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search plots and sites' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'Active' }));
    expect(screen.getByText('Plot A-9')).toBeInTheDocument();
    expect(screen.queryByText('Garden Plot')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Filter by status' }));
    fireEvent.click(screen.getByRole('option', { name: 'All statuses' }));
    fireEvent.click(screen.getByRole('button', { name: 'Filter by availability' }));
    fireEvent.click(screen.getByRole('option', { name: 'Sold' }));
    expect(screen.queryByText('Plot A-9')).toBeNull();
    expect(screen.getByText('Garden Plot')).toBeInTheDocument();
  });

  it('offers the complete area list and recalculates every area and per-unit price', async () => {
    fetchApiMock.mockResolvedValueOnce({
      ...inventory,
      plots: [
        inventory.plots[0],
        { id: 10, name: 'Garden Plot', address: '99 Garden Road', area: '900 sq ft', price: '150000', availability: 'SOLD', isActive: true },
      ],
    });
    renderPage();
    await screen.findByText('Plot A-9');

    const areaUnit = screen.getByRole('button', { name: 'Area unit' });
    fireEvent.click(areaUnit);
    const areaList = screen.getByRole('listbox', { name: 'Area unit' });
    expect(areaList).toHaveStyle({ maxHeight: '136px', overflowY: 'auto' });
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Sq. Ft. (ft²)', 'Sq. M. (m²)', 'Sq. Yd. (yd² / Gaj)', 'Acre', 'Hectare',
      'Cent', 'Guntha / Gunta', 'Ground', 'Ankanam', 'Kanal', 'Marla',
      'Bigha (regional)', 'Katha (regional)', 'Biswa (regional)', 'Decimal',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Sq. Yd. (yd² / Gaj)' }));
    expect(screen.getAllByText('133 sq yd')).toHaveLength(1);
    expect(screen.getAllByText('100 sq yd')).toHaveLength(1);

    const priceUnit = screen.getByRole('button', { name: 'Price unit' });
    fireEvent.click(priceUnit);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      '₹ (INR)', '₹ / Sq. Ft.', '₹ / Sq. Yd.', '₹ / Sq. M.', '₹ / Cent',
      '₹ / Guntha', '₹ / Acre', '₹ / Hectare', '₹ / Ground', '₹ / Ankanam',
    ]);
    fireEvent.click(screen.getByRole('option', { name: '₹ / Sq. Ft.' }));
    expect(screen.getByText('₹208.33 / sq ft')).toBeInTheDocument();
    expect(screen.getByText('₹166.67 / sq ft')).toBeInTheDocument();
  });

  it('uses Address instead of Reference Code and Pickup Location in the plot form', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: /Add Plot \/ Site/i }));
    expect(screen.getByRole('dialog')).toHaveStyle({
      background: 'var(--modal-bg, #fff)',
      color: 'var(--text-primary)',
    });
    expect(screen.getByText('Address *', { selector: 'label' }).parentElement).toHaveStyle({ gridColumn: '1 / -1' });
    expect(screen.queryByLabelText(/Reference code/i)).toBeNull();
    const labels = Array.from(
      screen.getByRole('dialog').querySelectorAll('label'),
      (label) => label.childNodes[0]?.textContent?.trim(),
    );
    expect(labels.slice(0, 10)).toEqual([
      'Name *', 'Plot number *', 'Block *', 'Availability *', 'Area *', 'Area unit *', 'Price *',
      'Road width *', 'Facing', 'Residential / Commercial *',
    ]);
    [
      'Name *', 'Plot number *', 'Block *', 'Availability *', 'Area *', 'Area unit *',
      'Price *', 'Road width *', 'Residential / Commercial *', 'Address *',
    ].forEach((label) => expect(screen.getByLabelText(label)).toBeRequired());
    expect(screen.queryByText('Exact plot boundary')).toBeNull();
    expect(screen.queryByTestId('boundary-editor')).toBeNull();
  });

  it('warns immediately while typing a duplicate plot number for the same plot name', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: /Add Plot \/ Site/i }));

    fireEvent.change(screen.getByRole('textbox', { name: 'Name *' }), { target: { value: '  plot a-9  ' } });
    const plotNumberInput = screen.getByRole('textbox', { name: 'Plot number *' });
    fireEvent.change(plotNumberInput, { target: { value: ' a-9 ' } });

    expect(screen.getByRole('alert')).toHaveTextContent('This plot number already exists');
    expect(plotNumberInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: /^Save$/i })).toBeDisabled();

    fireEvent.change(plotNumberInput, { target: { value: 'A-10' } });
    expect(screen.queryByText(/This plot number already exists/i)).toBeNull();
    expect(screen.getByRole('button', { name: /^Save$/i })).toBeEnabled();
  });

  it('allows the current plot number when editing that same inventory row', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Plot A-9' }));

    expect(screen.queryByText(/This plot number already exists/i)).toBeNull();
    expect(screen.getByRole('button', { name: /^Save$/i })).toBeEnabled();
  });

  it('only selects locations already added in Pickup Inventory', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: /Add Plot \/ Site/i }));
    const dialog = screen.getByRole('dialog', { name: 'Add Plot / Site' });
    expect(dialog).toHaveClass('pickup-plot-modal--generic');
    expect(dialog.querySelector('.pickup-plot-modal__header')).toBeInTheDocument();
    expect(dialog.querySelector('.pickup-plot-modal__body')).toBeInTheDocument();
    expect(dialog.querySelector('.pickup-plot-modal__footer')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Pickup locations (select multiple)' })).toHaveTextContent(
      'Select one or more pickup locations',
    );
    expect(screen.queryByRole('button', { name: /Add location/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /View all pickup locations/i })).toBeNull();
    expect(screen.queryByPlaceholderText('Start typing a pickup location address...')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Pickup locations (select multiple)' }));
    expect(screen.getByRole('checkbox', { name: 'North Gate · 10 Market Road' })).toBeInTheDocument();
  });

  it('selects and submits multiple pickup locations', async () => {
    const inventoryWithTwoLocations = {
      ...inventory,
      pickupLocations: [
        inventory.pickupLocations[0],
        { id: 2, name: 'South Gate', address: '22 Garden Road', isActive: true, plotCount: 0 },
      ],
    };
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/pickup-plot-inventory' && !options) return Promise.resolve(inventoryWithTwoLocations);
      return Promise.resolve({});
    });
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: /Add Plot \/ Site/i }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name *' }), { target: { value: 'Plot B-10' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Plot number *' }), { target: { value: 'B-10' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Block *' }), { target: { value: 'B' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Area *' }), { target: { value: '1200' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Price *' }), { target: { value: '300000' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Road width *' }), { target: { value: '40 ft' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Residential / Commercial *' }), { target: { value: 'RESIDENTIAL' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Address *' }), { target: { value: '26 Lake Road' } });

    fireEvent.click(screen.getByRole('button', { name: 'Pickup locations (select multiple)' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'North Gate · 10 Market Road' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'South Gate · 22 Garden Road' }));

    const selected = screen.getByLabelText('Selected pickup locations');
    expect(selected).toHaveTextContent('North Gate');
    expect(selected).toHaveTextContent('South Gate');
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => expect(notify.confirm).toHaveBeenCalledWith({
      title: 'Confirm new plot',
      message: 'Are you sure you want to add Plot B-10 to Plot B-10?',
      confirmText: 'Add plot',
      cancelText: 'Cancel',
    }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/plots',
      expect.objectContaining({ method: 'POST' }),
    ));
    const createCall = fetchApiMock.mock.calls.find(([url, options]) => (
      url === '/api/pickup-plot-inventory/plots' && options?.method === 'POST'
    ));
    expect(JSON.parse(createCall[1].body).pickupLocationIds).toEqual([1, 2]);
  });

  it('suggests matching addresses and fills the selected result', async () => {
    googleAddressSuggestMock.mockResolvedValueOnce([
      {
        lat: 12.9352,
        lng: 77.6245,
        display_name: 'CA-17, 6th Cross, Koramangala, Bengaluru, Karnataka, India',
      },
      {
        lat: 12.9279,
        lng: 77.6271,
        display_name: 'Koramangala 4th Block, Bengaluru, Karnataka, India',
      },
    ]);
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: /Add Plot \/ Site/i }));

    const addressInput = screen.getByRole('combobox', { name: 'Address *' });
    expect(addressInput).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(addressInput, { target: { value: 'Koramangala' } });

    expect(await screen.findByRole('listbox', { name: 'Address suggestions' })).toBeInTheDocument();
    expect(googleAddressSuggestMock).toHaveBeenCalledWith('Koramangala', 6);
    expect(screen.getByRole('listbox', { name: 'Address suggestions' }).querySelectorAll('[role="option"]')).toHaveLength(2);

    fireEvent.keyDown(addressInput, { key: 'ArrowDown' });
    fireEvent.keyDown(addressInput, { key: 'Enter' });
    expect(addressInput).toHaveValue('Koramangala 4th Block, Bengaluru, Karnataka, India');
    expect(screen.queryByRole('listbox', { name: 'Address suggestions' })).toBeNull();
  });

  it('preserves stored GPS points and opens the highlighted boundary viewer', async () => {
    const surveyedPlot = {
      ...inventory.plots[0],
      boundaryAreaSqFt: 12875.4,
      boundary: [
        { latitude: 12.935, longitude: 77.61 },
        { latitude: 12.935, longitude: 77.6101 },
        { latitude: 12.9351, longitude: 77.6101 },
      ],
    };
    fetchApiMock.mockResolvedValueOnce({ ...inventory, plots: [surveyedPlot] });
    renderPage();
    await screen.findByText('Plot A-9');

    fireEvent.click(screen.getByRole('button', { name: 'View highlighted boundary for Plot A-9' }));
    expect(screen.getByRole('dialog', { name: 'Plot A-9 highlighted boundary' })).toBeInTheDocument();
    expect(screen.getByTestId('boundary-viewer')).toHaveTextContent('3 GPS points');
    fireEvent.click(screen.getByRole('button', { name: 'Close boundary map' }));

    fireEvent.click(screen.getByRole('button', { name: 'Edit Plot A-9' }));
    expect(screen.queryByTestId('boundary-editor')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => expect(notify.confirm).toHaveBeenCalledWith({
      title: 'Confirm plot changes',
      message: 'Are you sure you want to save changes to Plot A-9 in Plot A-9?',
      confirmText: 'Save changes',
      cancelText: 'Cancel',
    }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/plots/9',
      expect.objectContaining({ method: 'PUT' }),
    ));
    const update = fetchApiMock.mock.calls.find(([url]) => url === '/api/pickup-plot-inventory/plots/9');
    expect(JSON.parse(update[1].body).boundary).toHaveLength(3);
  });

  it('keeps the edit dialog open and does not update when confirmation is cancelled', async () => {
    notify.confirm.mockResolvedValueOnce(false);
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: 'Edit Plot A-9' }));
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => expect(notify.confirm).toHaveBeenCalled());
    expect(screen.getByRole('dialog', { name: 'Edit Plot / Site' })).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.some(([url, options]) => (
      url === '/api/pickup-plot-inventory/plots/9' && options?.method === 'PUT'
    ))).toBe(false);
  });

  it('activates or deactivates a plot through the status endpoint', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate Plot A-9' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/plots/9/status',
      { method: 'PATCH', body: JSON.stringify({ isActive: false }) },
    ));
  });

  it('deletes an available plot through the delete endpoint', async () => {
    renderPage();
    await screen.findByText('Plot A-9');
    fireEvent.click(screen.getByRole('button', { name: 'Delete Plot A-9' }));
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/plots/9',
      { method: 'DELETE' },
    ));
    expect(screen.getByRole('button', { name: 'Deactivate Plot A-9' })).toBeInTheDocument();
  });

  it('shows deletion only for unbooked available or on-hold plots', async () => {
    fetchApiMock.mockResolvedValueOnce({
      ...inventory,
      plots: [
        inventory.plots[0],
        { ...inventory.plots[0], id: 10, name: 'Plot On Hold', availability: 'HOLD' },
        { ...inventory.plots[0], id: 11, name: 'Plot Being Shown', hasActiveBookingWorkflow: true },
        { ...inventory.plots[0], id: 12, name: 'Plot Booked', availability: 'BOOKED' },
        { ...inventory.plots[0], id: 13, name: 'Plot Sold', availability: 'SOLD' },
        { ...inventory.plots[0], id: 14, name: 'Inactive Available Plot', isActive: false },
      ],
    });
    renderPage();
    expect(await screen.findByText('Plot On Hold')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Delete Plot A-9' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Plot On Hold' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Inactive Available Plot' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activate Inactive Available Plot' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Plot Being Shown' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Plot Booked' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete Plot Sold' })).toBeNull();
  });

  it('imports plots from the CSV/Excel dialog and reloads the inventory', async () => {
    fetchApiMock.mockImplementation((url, options) => {
      if (url === '/api/pickup-plot-inventory/plots/import' && options?.method === 'POST') {
        return Promise.resolve({ total: 1, created: 0, updated: 1 });
      }
      if (url === '/api/pickup-plot-inventory' && !options) return Promise.resolve(inventory);
      return Promise.resolve({});
    });
    renderPage();
    await screen.findByText('Plot A-9');

    fireEvent.click(screen.getByRole('button', { name: 'Import CSV/Excel' }));
    expect(screen.getByRole('dialog', { name: 'Import plots and sites' })).toBeInTheDocument();
    const csv = 'Plot / Site name,Plot number,Block,Address,Pickup location names,Area,Area unit,Price,Availability,Road width,Facing,Property type\nPlot A-9,A-9,A,25 Lake Road,North Gate,1200,SQ_FT,250000,AVAILABLE,30 ft,EAST,RESIDENTIAL\n';
    fireEvent.change(screen.getByLabelText('CSV or Excel file'), {
      target: { files: [new File([csv], 'plots.csv', { type: 'text/csv' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import data' }));

    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(
      '/api/pickup-plot-inventory/plots/import',
      expect.objectContaining({ method: 'POST' }),
    ));
    const importCall = fetchApiMock.mock.calls.find(([url]) => url.endsWith('/plots/import'));
    expect(JSON.parse(importCall[1].body).rows[0]).toMatchObject({
      name: 'Plot A-9', plotNumber: 'A-9', pickupLocationNames: 'North Gate', areaUnit: 'SQ_FT',
    });
    expect(JSON.parse(importCall[1].body).rows[0]).not.toHaveProperty('notes');
    expect(JSON.parse(importCall[1].body).rows[0]).not.toHaveProperty('isActive');
    await waitFor(() => expect(notify.success).toHaveBeenCalledWith('Import complete: 0 created, 1 updated.'));
  });

  it('downloads the plot/site template without Notes, Active, or TRUE/FALSE columns', async () => {
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    const createObjectURL = vi.fn(() => 'blob:plot-template');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      renderPage();
      await screen.findByText('Plot A-9');
      fireEvent.click(screen.getByRole('button', { name: 'Import CSV/Excel' }));
      fireEvent.click(screen.getByRole('button', { name: 'CSV template' }));

      expect(createObjectURL).toHaveBeenCalledOnce();
      const csv = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(createObjectURL.mock.calls[0][0]);
      });
      const [headers, example] = String(csv).trim().split(/\r?\n/);
      expect(headers).toBe('Plot / Site name,Plot number,Block,Address,Pickup location names,Area,Area unit,Price,Availability,Road width,Facing,Property type');
      expect(headers).not.toMatch(/Notes|Active/);
      expect(example).not.toMatch(/TRUE|FALSE/);
    } finally {
      anchorClick.mockRestore();
      if (originalCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL });
      else delete URL.createObjectURL;
      if (originalRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL });
      else delete URL.revokeObjectURL;
    }
  });
});
