import { describe, expect, it } from 'vitest';
import { resolveNotificationLink } from '../utils/notificationLinks';

describe('subscription notification links', () => {
  it('opens My Subscription for old subscription notices saved with /settings', () => {
    expect(resolveNotificationLink({ title: 'CRM subscription purchased', entityType: 'Subscription', link: '/settings' }, 'generic')).toBe('/settings?section=subscription');
    expect(resolveNotificationLink({ title: 'Your CRM subscription has been cancelled', entityType: 'tenant-management', link: '/settings' }, 'generic')).toBe('/settings?section=subscription');
  });

  it('leaves unrelated settings notices alone', () => {
    expect(resolveNotificationLink({ title: 'Settings changed', entityType: 'Subscription', link: '/settings' }, 'generic')).toBe('/settings');
  });
});
