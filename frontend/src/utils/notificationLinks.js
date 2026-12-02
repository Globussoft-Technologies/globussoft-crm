export function resolveNotificationLink(notification, vertical) {
  const link = notification?.link;

  if (
    String(notification?.entityType || '').toLowerCase() === 'task'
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
    && String(notification?.entityType || '').toLowerCase() === 'lead'
    && /^\/contacts\/\d+(?:[/?#]|$)/.test(link)
  ) {
    return link.replace(/^\/contacts\//, '/travel/leads/');
  }

  return link;
}
