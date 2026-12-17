// Compatibility cleanup for layouts persisted before these cards retired.
const RETIRED_GENERIC_WIDGET_KEYS = new Set([
  'generic-expected-revenue', 'generic-total-contacts', 'generic-conversion-rate',
]);

export function isAvailableGenericDashboardWidget(widgetKey) {
  return !RETIRED_GENERIC_WIDGET_KEYS.has(widgetKey);
}

export function orderDashboardItems(items, orderedKeys) {
  const savedPositions = new Map((orderedKeys || []).map((key, index) => [String(key), index]));
  return items
    .map((item, index) => ({ item, index, key: String(item?.key ?? `dashboard-item-${index}`) }))
    .sort((left, right) => {
      const leftPosition = savedPositions.get(left.key) ?? Number.MAX_SAFE_INTEGER;
      const rightPosition = savedPositions.get(right.key) ?? Number.MAX_SAFE_INTEGER;
      return leftPosition - rightPosition || left.index - right.index;
    })
    .map(({ item }) => item);
}
