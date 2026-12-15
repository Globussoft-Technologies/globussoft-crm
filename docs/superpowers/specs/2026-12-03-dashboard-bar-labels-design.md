# Dashboard Bar Labels Design

## Intent

Keep labels visible in the Dashboard's horizontal funnel and vertical status bar charts when cards are resized or viewed on narrow screens.

## Goals

- Preserve the current chart data, colors, values, tooltips, and card behavior.
- Reserve predictable space for category labels within each chart column/row.
- Allow labels to wrap or ellipsis within the available card size, with the full value available through the existing tooltip.
- Keep the layout responsive to the chart card's width and height.

## Non-goals

- No changes to API responses, chart data selection, sorting, colors, or dashboard functionality.
- No replacement of the custom chart renderers with Recharts.

## Approach

Retain `DashboardBarList` and adjust its responsive layout styles plus scoped Dashboard CSS. The vertical status chart will use an explicit label track that cannot be collapsed by flex/grid sizing. The horizontal funnel chart will give its label column a responsive minimum and allow the bar area to shrink safely. Regression coverage will assert these layout contracts in `Dashboard.test.jsx`.

## Constraints

- Follow the existing inline-style and scoped CSS conventions in `Dashboard.jsx`/`Dashboard.css`.
- Preserve unrelated work already present in the working tree.
