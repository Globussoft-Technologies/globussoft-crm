# Dashboard Customize Controls Design

**Intent:** Make the dashboard header controls reflect whether the dashboard is
being customized.

**Behavior:** In normal mode, show only the existing “Customize / Use default
layout” toggle. While customizing, hide that toggle and show only the widget
settings, save, and close controls. Saving or closing exits customize mode and
restores the toggle.

**Approach:** Reuse the existing `isLayoutEditing` state as the single render
boundary. No handler, persistence, styling, or API changes are needed.

**Non-goals:** Change layout persistence, customize-modal behavior, button
styling, or dashboard permissions.
