export function resolveNotificationLink(notification, vertical) {
  const link = notification?.link;
  const entityType = String(notification?.entityType || '').toLowerCase();
  const entityId = Number(notification?.entityId);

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
