import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import PasswordInput from '../components/PasswordInput';

describe('<PasswordInput /> visibility toggle', () => {
  it('shows a closed eye while hidden and an open eye while the password is visible', () => {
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
    expect(showButton.querySelector('svg')).toHaveClass('lucide-eye-off');

    fireEvent.click(showButton);

    const hideButton = screen.getByRole('button', { name: 'Hide password' });
    expect(input).toHaveAttribute('type', 'text');
    expect(hideButton.querySelector('svg')).toHaveClass('lucide-eye');
  });
});
