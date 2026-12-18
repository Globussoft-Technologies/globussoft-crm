export const CONTACT_LIFECYCLE_UPDATED_EVENT = 'crm:contact-lifecycle-updated';
export const CONTACT_NOTE_UPDATED_EVENT = 'crm:contact-note-updated';
export const CONTACT_TAGS_UPDATED_EVENT = 'crm:contact-tags-updated';

export function broadcastContactTagsUpdate(contactId, tags) {
  if (typeof window === 'undefined' || contactId == null) return;
  window.dispatchEvent(new CustomEvent(CONTACT_TAGS_UPDATED_EVENT, {
    detail: { contactId, tags },
  }));
}

export function broadcastContactNoteUpdate(contactId, activity) {
  if (typeof window === 'undefined' || contactId == null || !activity?.id) return;
  window.dispatchEvent(new CustomEvent(CONTACT_NOTE_UPDATED_EVENT, {
    detail: { contactId, activity },
  }));
}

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
