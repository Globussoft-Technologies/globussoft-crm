# Dashboard Default Layout Design

## Intent

Give the Generic CRM dashboard a fixed, predictable Default layout that shows each dashboard widget in its all-time view. Users may enter the existing customization flow, save a separate customized layout, and switch back to the fixed Default layout at any time.

## Goals

- Start the dashboard in Default mode.
- Keep the Default layout independent from saved customization.
- Preserve customized widget selection, order, sizes, and date-div settings when switching back to Default.
- Provide an explicit action to return to Default mode.

## Non-goals

- Do not change date-range controls or API data aggregation.
- Do not change non-Generic dashboard verticals.
- Do not remove or overwrite a user’s saved customized layout.

## Approach

The dashboard will use an explicit display mode: `default` or `custom`. The fixed Default mode will be derived from the existing dashboard widget catalog/order and will force each displayed widget to its single `all` preset. The existing customization state and persistence remain separate. Entering customization switches to `custom`; saving keeps the customized layout. A `Use default layout` action switches to `default` and resets only the visual card-order/size draft, without deleting customized widget settings.

The implementation will add focused frontend tests for the mode state, the all-time default rendering, and the non-destructive return-to-default action. Existing dashboard behavior and non-Generic layouts remain unchanged.
