
import {
  Check,
  CheckCheck,
  Clock,
  AlertTriangle,
} from 'lucide-react';

// Wave 7D — PRD Gap §7 item 3 — delivery-tick icon per WhatsAppMessage.status.
// Icons are familiar to anyone who's used WhatsApp on a phone:
//   QUEUED → small clock (still being dispatched)
//   SENT   → single grey check
//   DELIVERED → single grey check
//   READ   → double blue check
//   FAILED → red triangle/exclamation
// QUEUED is treated as "no checkmark yet" — the row's status text alongside
// already says it. Returns null for inbound messages (we never emit these
// statuses for INBOUND rows; they're stored as 'RECEIVED').
export default function DeliveryTicks({ status, direction }) {
  if (direction !== 'OUTBOUND') return null;
  const statusLabel = {
    QUEUED: 'Queued for delivery',
    SENT: 'Sent to WhatsApp',
    DELIVERED: 'Delivered to recipient',
    READ: 'Read by recipient',
    FAILED: 'WhatsApp delivery failed',
  }[status];
  const accessibilityProps = statusLabel
    ? { 'aria-label': statusLabel, title: statusLabel }
    : {};
  if (status === 'READ') {
    return <CheckCheck size={17} strokeWidth={2.5} color="var(--chat-read-tick)" {...accessibilityProps} data-testid="delivery-tick-read" />;
  }
  if (status === 'DELIVERED') {
    return <Check size={16} strokeWidth={2.5} color="currentColor" {...accessibilityProps} data-testid="delivery-tick-delivered" />;
  }
  if (status === 'SENT') {
    return <Check size={16} strokeWidth={2.5} color="currentColor" {...accessibilityProps} data-testid="delivery-tick-sent" />;
  }
  if (status === 'FAILED') {
    return <AlertTriangle size={14} color="#ef4444" {...accessibilityProps} data-testid="delivery-tick-failed" />;
  }
  if (status === 'QUEUED') {
    return <Clock size={12} color="currentColor" {...accessibilityProps} data-testid="delivery-tick-queued" />;
  }
  return null;
}
