export const CONTACT_LIFECYCLE_UPDATED_EVENT = 'crm:contact-lifecycle-updated';

export function broadcastContactLifecycleUpdate(contact) {
  if (typeof window === 'undefined' || contact?.id == null) return;

  window.dispatchEvent(new CustomEvent(CONTACT_LIFECYCLE_UPDATED_EVENT, {
    detail: {
      id: contact.id,
      status: contact.status,
      lifecycleStageKey: contact.lifecycleStageKey,
      updatedAt: contact.updatedAt,
    },
  }));
}
