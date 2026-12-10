export default function CompactStatChip({
  icon: Icon,
  label,
  value,
  color = 'var(--accent-color)',
  active = false,
  onClick,
  ariaLabel,
  className = '',
}) {
  return (
    <button
      type="button"
      className={`compact-stat-chip${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel || `${label}: ${value}`}
      aria-pressed={active}
      onClick={onClick}
      style={{
        '--compact-stat-color': color,
        height: 38,
        minHeight: 38,
        padding: '0 0.85rem',
        borderRadius: 999,
        border: `1px solid color-mix(in srgb, ${color} 34%, var(--border-color))`,
        background: `color-mix(in srgb, ${color} 9%, var(--surface-color, #fff))`,
        color,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.38rem',
        boxSizing: 'border-box',
        whiteSpace: 'nowrap',
        font: 'inherit',
        fontSize: '0.8rem',
        fontWeight: 600,
        lineHeight: 1,
        cursor: onClick ? 'pointer' : 'default',
        boxShadow: active ? `0 0 0 2px color-mix(in srgb, ${color} 22%, transparent)` : 'none',
      }}
    >
      {Icon && <Icon size={14} aria-hidden="true" />}
      <span>{label}</span><span aria-hidden="true">:</span>
      <strong style={{ fontSize: '0.85rem', color: 'inherit' }}>{value}</strong>
    </button>
  );
}
