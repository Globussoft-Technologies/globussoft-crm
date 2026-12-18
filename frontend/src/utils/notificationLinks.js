export function resolveNotificationLink(notification, vertical) {
  const link = notification?.link;
  const entityType = String(notification?.entityType || '').toLowerCase();
  const entityId = Number(notification?.entityId);

  // Subscription notifications created before the deep link was added still
  // have /settings stored in the database. Open the relevant settings panel.
  if (
    (entityType === 'subscription' || entityType === 'tenant-management')
    && /subscription/i.test(String(notification?.title || ''))
    && typeof link === 'string'
    && /^\/settings(?:\/?|\?section=general)$/.test(link)
  ) {
    return '/settings?section=subscription';
  }

  if (
    entityType === 'traveldiagnostic'
    && Number.isInteger(entityId)
    && entityId > 0
    && (typeof link !== 'string' || !link)
  ) {
    return `/travel/diagnostics/${entityId}?source=advisor-outreach-reminder`;
  }

  if (
    entityType === 'task'
    && Number.isFinite(Number(notification?.entityId))
    && (typeof link !== 'string' || !link || /^\/tasks(?:[?#]|$)/.test(link))
  ) {
    const taskLink = new URL(link || '/tasks', 'http://localhost');
    taskLink.searchParams.set('taskId', String(notification.entityId));
    return `${taskLink.pathname}${taskLink.search}${taskLink.hash}`;
  }

  if (
    entityType === 'travelmeetingbooking'
    && Number.isInteger(entityId)
    && entityId > 0
    && typeof link === 'string'
    && /^\/travel\/meeting-forms(?:[?#]|$)/.test(link)
  ) {
    const meetingLink = new URL(link, 'http://localhost');
    if (!meetingLink.searchParams.has('bookingId')) meetingLink.searchParams.set('bookingId', String(entityId));
    return `${meetingLink.pathname}${meetingLink.search}${meetingLink.hash}`;
  }

  if (
    entityType === 'calendar_alert'
    && vertical === 'travel'
    && `${notification?.title || ''} ${notification?.message || ''}`.toLowerCase().includes('conversation with tmc')
  ) {
    const reminderLink = new URL('/calendar-sync', 'http://localhost');
    const title = String(notification.title || '').replace(/^Meeting reminder:\s*/i, '').replace(/^Meeting starting in \d+ mins:\s*/i, '').trim();
    if (title) reminderLink.searchParams.set('highlightTitle', title);
    return `${reminderLink.pathname}${reminderLink.search}`;
  }

  if (typeof link !== 'string' || !link) return link;

  if (
    vertical === 'travel'
    && entityType === 'lead'
    && /^\/contacts\/\d+(?:[/?#]|$)/.test(link)
  ) {
    return link.replace(/^\/contacts\//, '/travel/leads/');
  }

  return link;
}
