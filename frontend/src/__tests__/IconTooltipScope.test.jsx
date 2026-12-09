import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import IconTooltipScope from '../components/ui/IconTooltipScope';

it('portals the visual label outside the card and removes it on pointer exit or blur', () => {
  const { container, unmount } = render(<IconTooltipScope>
    <button aria-label="Delete page" title="Delete page" data-icon-tip="Delete page" data-tip-position="below" data-tip-gap="7" data-tip-tone="danger" />
  </IconTooltipScope>);
  const button = screen.getByRole('button', { name: 'Delete page' });
  expect(button).not.toHaveAttribute('title');
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 12, width: 32, top: 8, bottom: 40 });
  fireEvent.pointerOver(button);
  const tip = screen.getByText('Delete page');
  expect(container).not.toContainElement(tip);
  expect(tip).toHaveAttribute('aria-hidden', 'true');
  expect(tip).toHaveAttribute('data-tone', 'danger');
  expect(tip).toHaveAttribute('data-position', 'below');
  expect(tip.style.top).toBe('47px');
  fireEvent.pointerOut(button);
  expect(tip).not.toBeInTheDocument();
  button.focus();
  expect(screen.getByRole('button')).toHaveFocus();
  fireEvent.focusIn(button);
  expect(screen.getByText('Delete page')).toBeInTheDocument();
  fireEvent.blur(button);
  expect(screen.queryByText('Delete page')).not.toBeInTheDocument();
  unmount();
  expect(button).toHaveAttribute('title', 'Delete page');
});
