import { describe, test, expect } from 'vitest';
import { createRequire } from 'node:module';
const requireCJS = createRequire(import.meta.url);
const { leadDuplicateIds } = requireCJS('../../lib/leadDuplicateIds');

describe('leadDuplicateIds', () => {
  test('finds all members across email, phone, and name with company', () => {
    const contacts = [
      { id: 1, email: ' A@EXAMPLE.COM ', phone: null, name: 'A', company: null },
      { id: 2, email: 'a@example.com', phone: null, name: 'B', company: null },
      { id: 3, email: null, phone: '+91 98765 43210', name: 'C', company: null },
      { id: 4, email: null, phone: '9876543210', name: 'D', company: null },
      { id: 5, email: null, phone: null, name: ' Alex ', company: 'Acme' },
      { id: 6, email: null, phone: null, name: 'alex', company: ' ACME ' },
      { id: 7, email: null, phone: null, name: 'Solo', company: null },
    ];
    expect(leadDuplicateIds(contacts).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});
