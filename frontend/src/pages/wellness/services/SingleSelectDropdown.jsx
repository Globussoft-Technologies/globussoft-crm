import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { anchorDropdown, estimateDropdownHeight, DROPDOWN_MAX_HEIGHT } from './shared';

// Single-select variant of MultiSelectDropdown — same portal anchoring + theme
// vars so light/dark and wellness/generic all render consistently. Replaces the
// native <select> which leaks browser-default chrome on the ticket-tier field.
export default function SingleSelectDropdown({
  value,
  onChange,
  options,
  buttonStyle = {},
  disabled = false,
  search,
  onSearch,
  searchLabel = 'Search options',
  searchPlaceholder = 'Search…',
  emptyMessage = 'No options match your search',
  alwaysVisibleValues = [],
  buttonTestId,
  buttonAriaLabel,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [menuRect, setMenuRect] = useState({ openUp: false, top: 0, bottom: 0, left: 0, width: 0, maxHeight: DROPDOWN_MAX_HEIGHT });
  const buttonRef = useRef(null);

  const selected = options.find((o) => o.value === value);
  const selectedLabel = selected ? selected.label : '';
  const normalizedSearch = String(search || '').trim().toLocaleLowerCase();
  const persistentOptions = normalizedSearch
    ? options.filter((option) => alwaysVisibleValues.includes(option.value))
    : [];
  const matchingOptions = normalizedSearch
    ? options.filter((option) => (
      !alwaysVisibleValues.includes(option.value)
      && option.label.toLocaleLowerCase().includes(normalizedSearch)
    ))
    : options;
  const visibleOptions = normalizedSearch
    ? [...persistentOptions, ...matchingOptions]
    : options;

  const updateRect = useCallback(() => {
    if (!buttonRef.current) return;
    // Pass the menu's own appetite so a short list is not treated as if it
    // needed the full 340px and flipped over the trigger for no reason.
    setMenuRect(anchorDropdown(buttonRef.current, {
      desiredHeight: onSearch ? DROPDOWN_MAX_HEIGHT : estimateDropdownHeight(options.length),
    }));
  }, [onSearch, options.length]);

  const handleOpen = () => {
    updateRect();
    setIsOpen((v) => !v);
  };

  useEffect(() => {
    if (!isOpen) return;
    updateRect();
    window.addEventListener('scroll', updateRect, true);
    window.addEventListener('resize', updateRect);
    return () => {
      window.removeEventListener('scroll', updateRect, true);
      window.removeEventListener('resize', updateRect);
    };
  }, [isOpen, updateRect]);

  useEffect(() => {
    const handleEscape = (e) => {
      if (e.key === 'Escape' && isOpen) setIsOpen(false);
    };
    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
  }, [isOpen]);

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleOpen}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-controls={buttonTestId ? `${buttonTestId}-options` : undefined}
        aria-label={buttonAriaLabel}
        data-testid={buttonTestId}
        style={{
          width: '100%',
          padding: '0.6rem 0.75rem',
          background: 'var(--surface-color, rgba(255,255,255,0.04))',
          border: isOpen
            ? '1px solid var(--primary-color, var(--accent-color))'
            : '1px solid var(--border-color, rgba(255,255,255,0.1))',
          borderRadius: '6px',
          color: 'var(--text-primary)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.65 : 1,
          fontSize: '0.9rem',
          transition: 'border-color 0.2s, background 0.2s',
          ...buttonStyle,
        }}
      >
        <span style={{ textAlign: 'left', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedLabel}
        </span>
        <ChevronDown size={16} style={{ marginLeft: '0.5rem', flexShrink: 0, transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s' }} />
      </button>

      {isOpen && createPortal(
        <>
          <div
            style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, zIndex: 9998 }}
            onClick={() => setIsOpen(false)}
          />
          <div
            data-testid={buttonTestId ? `${buttonTestId}-menu` : undefined}
            style={{
              position: 'fixed',
              // Upward menus are pinned by their bottom edge so they hug the
              // trigger whatever their rendered height turns out to be.
              ...(menuRect.openUp ? { bottom: menuRect.bottom } : { top: menuRect.top }),
              left: menuRect.left,
              width: menuRect.width,
              ...(onSearch ? { height: menuRect.maxHeight } : {}),
              maxHeight: menuRect.maxHeight,
              background: 'var(--bg-color)',
              border: '1px solid var(--border-color)',
              borderRadius: '8px',
              overflow: 'hidden',
              boxShadow: 'var(--shadow-lg, 0 20px 25px -5px rgba(0,0,0,0.25), 0 10px 10px -5px rgba(0,0,0,0.15))',
              zIndex: 10000,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {onSearch && (
              <input
                type="search"
                aria-label={searchLabel}
                placeholder={searchPlaceholder}
                autoFocus
                value={search || ''}
                onChange={(event) => onSearch(event.target.value)}
                style={{
                  display: 'block',
                  flex: '0 0 auto',
                  width: 'calc(100% - 1rem)',
                  boxSizing: 'border-box',
                  padding: '0.65rem',
                  margin: '0.5rem',
                  border: '1px solid var(--border-color)',
                  borderRadius: 6,
                  background: 'var(--surface-color)',
                  color: 'var(--text-primary)',
                }}
              />
            )}
            <div
              role="listbox"
              id={buttonTestId ? `${buttonTestId}-options` : undefined}
              aria-label={searchLabel.replace(/^Search /i, '')}
              style={{ overflowY: 'auto', overflowX: 'hidden', flex: '1 1 auto', minHeight: 0 }}
            >
              {visibleOptions.length === 0 ? (
                <div style={{ padding: '1rem', color: 'var(--text-secondary)', textAlign: 'center', fontSize: '0.85rem' }}>
                  {emptyMessage}
                </div>
              ) : <>
                {visibleOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  return (
                    <div
                      key={opt.value}
                      role="option"
                      aria-selected={isSelected}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => { onChange(opt.value); setIsOpen(false); }}
                      style={{
                        padding: '0.65rem 1rem',
                        cursor: 'pointer',
                        borderBottom: idx < visibleOptions.length - 1 ? '1px solid var(--border-light, var(--border-color))' : 'none',
                        transition: 'background 0.15s ease',
                        backgroundColor: isSelected ? 'var(--subtle-bg-3, var(--accent-bg))' : 'transparent',
                        fontSize: '0.9rem',
                        color: 'var(--text-primary)',
                        fontWeight: isSelected ? 500 : 400,
                      }}
                      onMouseEnter={(e) => {
                        if (!isSelected) {
                          e.currentTarget.style.backgroundColor = 'var(--hover-bg, var(--subtle-bg))';
                        }
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.backgroundColor = isSelected ? 'var(--subtle-bg-3, var(--accent-bg))' : 'transparent';
                      }}
                    >
                      {opt.label}
                    </div>
                  );
                })}
                {normalizedSearch && matchingOptions.length === 0 && (
                  <div style={{ padding: '0.75rem', color: 'var(--text-secondary)', textAlign: 'center', fontSize: '0.8rem' }}>
                    {emptyMessage}
                  </div>
                )}
              </>}
            </div>
          </div>
        </>,
        document.body
      )}
    </div>
  );
}
