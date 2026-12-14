import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import DeliveryTicks from '../pages/wellness/whatsapp/DeliveryTicks';

it('changes a single delivery tick to blue double ticks when the read receipt arrives', () => {
  const { rerender } = render(<DeliveryTicks direction="OUTBOUND" status="DELIVERED" />);
  expect(screen.getByLabelText('Delivered to recipient')).toHaveClass('lucide-check');
  rerender(<DeliveryTicks direction="OUTBOUND" status="READ" />);
  const seen = screen.getByLabelText('Read by recipient');
  expect(seen).toHaveClass('lucide-check-check');
  expect(seen).toHaveAttribute('stroke', 'var(--chat-read-tick)');
});
