import { Info } from 'lucide-react';
import IconTooltipScope from './ui/IconTooltipScope';

export default function PageHeaderInfo({ description }) {
  return (
    <IconTooltipScope style={{ display: 'inline-flex', flex: '0 0 auto' }}>
      <button
        type="button"
        aria-label="About this page"
        data-icon-tip={description}
        data-tip-position="below"
        data-tip-tone="light"
        data-tip-wrap="true"
        className="page-header-info-trigger"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 26,
          height: 26,
          padding: 0,
          border: 0,
          borderRadius: '50%',
          background: 'transparent',
          color: 'var(--text-secondary)',
          cursor: 'help',
        }}
      >
        <Info size={16} aria-hidden="true" />
      </button>
    </IconTooltipScope>
  );
}
