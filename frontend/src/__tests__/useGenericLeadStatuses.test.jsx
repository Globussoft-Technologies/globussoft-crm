import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../appContexts';
import { LEAD_STATUSES_CHANGED, useGenericLeadStatuses } from '../hooks/useGenericLeadStatuses';

const { fetchApi } = vi.hoisted(() => ({ fetchApi: vi.fn() }));
vi.mock('../utils/api', () => ({ fetchApi }));

const stagesFor = (label, status) => [{
  id: 'review', title: label,
  options: [{ id: 'review', label, status, backend: status, negative: false }],
}];
const wrapper = ({ children }) => (
  <AuthContext.Provider value={{ tenant: { id: 12 }, user: { userId: 7 } }}>
    {children}
  </AuthContext.Provider>
);

beforeEach(() => { fetchApi.mockReset().mockResolvedValue({}); });

describe('useGenericLeadStatuses', () => {
  it('resolves configured labels and stored values case-insensitively for display and editing', async () => {
    fetchApi.mockResolvedValue({ value: JSON.stringify(stagesFor('Not required', 'custom-review')) });
    const { result } = renderHook(() => useGenericLeadStatuses(true), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    for (const status of [' NOT REQUIRED ', 'custom-review', 'CUSTOM-REVIEW']) {
      expect(result.current.label(status)).toBe('Not required');
      expect(result.current.value(status)).toBe('custom-review');
    }
    expect(result.current.label('Removed status')).toBe('Removed status');
    expect(result.current.value('Removed status')).toBe('Removed status');
  });

  it('prefers a configured name over a legacy alias', async () => {
    fetchApi.mockResolvedValue({ value: JSON.stringify(stagesFor('Junk', 'custom-junk')) });
    const { result } = renderHook(() => useGenericLeadStatuses(true), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.label('junk')).toBe('Junk');
    expect(result.current.value('junk')).toBe('custom-junk');
  });

  it('keeps default legacy aliases usable when no tenant override exists', async () => {
    const { result } = renderHook(() => useGenericLeadStatuses(true), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    for (const [status, value] of [['new', 'Lead'], ['prospect', 'Contacted'], ['customer', 'Won'], ['junk', 'Unqualified']]) {
      expect(result.current.value(status)).toBe(value);
    }
    expect(result.current.label('Lead')).toBe('New');
    expect(result.current.error).toBe(false);
  });

  it('uses saved statuses immediately and ignores an older pending settings response', async () => {
    let finishLoading;
    fetchApi.mockImplementation(() => new Promise((resolve) => { finishLoading = resolve; }));
    const { result } = renderHook(() => useGenericLeadStatuses(true), { wrapper });
    act(() => window.dispatchEvent(new CustomEvent(LEAD_STATUSES_CHANGED, {
      detail: { scope: '12:7', stages: stagesFor('Awaiting review', 'saved-review') },
    })));
    expect(result.current.value('AWAITING REVIEW')).toBe('saved-review');
    await act(async () => finishLoading({}));
    expect(result.current.label('SAVED-REVIEW')).toBe('Awaiting review');
    expect(result.current.ready).toBe(true);
  });

  it('ignores status changes for a different tenant or user', async () => {
    const { result } = renderHook(() => useGenericLeadStatuses(true), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    for (const scope of ['13:7', '12:8']) {
      act(() => window.dispatchEvent(new CustomEvent(LEAD_STATUSES_CHANGED, {
        detail: { scope, stages: stagesFor('Review', 'other-review') },
      })));
      expect(result.current.value('Review')).toBe('Review');
      expect(result.current.options).not.toContainEqual({ value: 'other-review', label: 'Review' });
    }
  });
});
