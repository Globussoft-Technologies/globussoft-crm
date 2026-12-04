# Web Forms 150% Density Design

## Intent

Reduce Web Forms card titles at 150% browser zoom and let the library panel use the otherwise-empty space above the build footer.

## Scope

- Adjust only Generic CRM web-form card titles at the compact desktop viewport reached around 150% zoom.
- Reduce the Generic page bottom inset only while the Web Forms library is open, retaining `0.5rem` of breathing space above the build footer.
- Preserve native browser zoom, the existing three-column card layout, and all current uncommitted Web Forms work.
- Do not change the page heading, descriptions, metadata, status pills, buttons, global typography, or other CRM pages.

## Approach

Use the named `generic-main` container at `max-width: 1199px` in `WebForms.jsx` and reduce `.wf-library-card-title` from `0.78rem` to `0.70rem`, with enough selector specificity to override the desktop title rule. In library mode, replace the shared page bottom padding with `0.5rem` and remove the wrapper's remaining bottom padding; the existing flex/grid sizing then lets the forms panel consume the recovered height without covering the build footer. This is preferred over global root scaling or a fixed panel height, which would reduce accessibility or break shorter viewports.

Add a focused regression assertion for the compact title rule, then run the focused page tests and production build.

