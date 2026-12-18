import { describe, expect, test } from 'vitest';
import { createRequire } from 'node:module';

const requireCJS = createRequire(import.meta.url);
const { subscriptionEmailTemplate } = requireCJS('../../lib/subscriptionEmailTemplate');

describe('subscription emails', () => {
  test('renders the success artwork without a separate hosted image', () => {
    const html = subscriptionEmailTemplate({ event: 'purchased', subscription: { planName: 'Starter', amount: 29, currency: 'USD', status: 'ACTIVE' } });
    expect(html).toContain('background:#20bc58');
    expect(html).toContain('&#10003;');
    expect(html).not.toContain('subscription-email-success.png');
    expect(html).toContain('Contact Support</span>');
    expect(html).not.toContain('Contact Support</a>');
    expect(html).not.toContain('Log in');
    expect(html).not.toContain('All rights reserved');
  });
  test('shows cancellation details without promising access after an immediate cancellation', () => {
    const html = subscriptionEmailTemplate({ event: 'cancelled', adminName: '<Admin>', subscription: { planName: 'Starter', endDate: '2027-01-10T00:00:00Z' } });
    expect(html).toContain('Subscription Cancelled');
    expect(html).toContain('Access Until');
    expect(html).toContain('Ended');
    expect(html).not.toContain('Hi <Admin>');
  });

  test('shows a future access date when another plan remains', () => {
    const html = subscriptionEmailTemplate({ event: 'cancelled', subscription: { planName: 'Starter' }, accessUntil: '2027-02-10T00:00:00Z' });
    expect(html).toContain('Feb 10, 2027');
  });
});
