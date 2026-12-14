import { describe, expect, it } from 'vitest';
import {
  clearDashboardNavigation,
  dashboardNavigationState,
  dashboardPathForState,
} from '../utils/dashboardNavigation';

describe('dashboard navigation state', () => {
  it('uses the correct dashboard for each CRM vertical', () => {
    expect(dashboardPathForState(dashboardNavigationState('travel'))).toBe('/travel');
    expect(dashboardPathForState(dashboardNavigationState('wellness'))).toBe('/wellness');
    expect(dashboardNavigationState('generic')).toBeNull();
  });

  it('does not treat ordinary navigation state as dashboard navigation', () => {
    expect(dashboardPathForState({ fromSidebar: true })).toBeNull();
    expect(dashboardPathForState(undefined)).toBeNull();
  });

  it('clears a previously remembered dashboard origin', () => {
    sessionStorage.setItem('crm-dashboard-navigation', JSON.stringify({ dashboardPath: '/travel' }));

    clearDashboardNavigation();

    expect(sessionStorage.getItem('crm-dashboard-navigation')).toBeNull();
  });
});
