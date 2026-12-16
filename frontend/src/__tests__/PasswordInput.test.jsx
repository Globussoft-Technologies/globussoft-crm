import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import PasswordInput from '../components/PasswordInput';

describe('<PasswordInput /> visibility toggle', () => {
  it('shows the action icon for revealing or hiding the password and toggles visibility', () => {
    render(
      <PasswordInput
        aria-label="Password"
        value="secret-value"
        onChange={vi.fn()}
      />,
    );

    const input = screen.getByLabelText('Password');
    const showButton = screen.getByRole('button', { name: 'Show password' });

    expect(input).toHaveAttribute('type', 'password');
    expect(showButton.querySelector('svg')).toHaveClass('lucide-eye');

    fireEvent.click(showButton);

    const hideButton = screen.getByRole('button', { name: 'Hide password' });
    expect(input).toHaveAttribute('type', 'text');
    expect(hideButton.querySelector('svg')).toHaveClass('lucide-eye-off');

    fireEvent.click(hideButton);

    expect(input).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show password' }).querySelector('svg'))
      .toHaveClass('lucide-eye');
  });
});
