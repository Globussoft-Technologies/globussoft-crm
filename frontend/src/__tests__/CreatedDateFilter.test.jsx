import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import CreatedDateFilter from '../components/landing-pages/CreatedDateFilter';

it('keeps a custom range pending until Apply and orders dates selected backwards', () => {
  const change = vi.fn();
  render(<CreatedDateFilter value={{ preset: 'custom', start: '2026-11-12', end: '2026-11-27' }} onChange={change}/>);
  fireEvent.click(screen.getByRole('button', { name: /Created 12 Nov 2026 to 27 Nov 2026/ }));
  const panel = within(screen.getByRole('group', { name: 'Created date filter' }));
  const presets = within(panel.getByRole('group', { name: 'Quick ranges' }));
  expect(presets.getAllByRole('button')).toHaveLength(12);
  expect(presets.queryByRole('button', { name: 'Custom range' })).toBeNull();
  expect(panel.getByRole('button', { name: 'Custom range' })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(panel.getByRole('button', { name: '20 November 2026' }));
  expect(panel.getByRole('button', { name: 'Apply' })).toBeDisabled();
  fireEvent.click(panel.getByRole('button', { name: '9 November 2026' }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(panel.getByRole('button', { name: 'Apply' }));
  expect(change).toHaveBeenCalledWith({ preset:'custom', start:'2026-11-09', end:'2026-11-20' });
  expect(screen.queryByRole('group')).toBeNull();
});
