import { Info } from 'lucide-react';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import IconTooltipScope from './ui/IconTooltipScope';
import './PageHeaderInfo.css';

export default function PageHeaderInfo({ description, popover = false }) {
  const triggerRef = useRef(null);
  const [position, setPosition] = useState(null);
  const showPopover = () => {
    if (!popover || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.min(320, Math.max(220, window.innerWidth - 32));
    const left = Math.min(Math.max(16, rect.left), Math.max(16, window.innerWidth - width - 16));
    setPosition({ top: rect.bottom + 8, left, width });
  };
  const hidePopover = () => setPosition(null);

  return (
    <IconTooltipScope style={{ display: 'inline-flex', flex: '0 0 auto' }}>
      <button
        ref={triggerRef}
        type="button"
        aria-label="About this page"
        data-icon-tip={popover ? undefined : description}
        data-tip-position={popover ? undefined : 'below'}
        data-tip-tone={popover ? undefined : 'light'}
        data-tip-wrap={popover ? undefined : 'true'}
        aria-expanded={popover ? Boolean(position) : undefined}
        onMouseEnter={showPopover}
        onMouseLeave={hidePopover}
        onFocus={showPopover}
        onBlur={hidePopover}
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
      {popover && position && createPortal(
        <span role="tooltip" className="page-header-info-popover" style={position}>{description}</span>,
        document.body,
      )}
    </IconTooltipScope>
  );
}
