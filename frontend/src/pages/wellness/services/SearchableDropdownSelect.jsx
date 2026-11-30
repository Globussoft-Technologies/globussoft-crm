import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search } from 'lucide-react';
import { anchorDropdown, DROPDOWN_MAX_HEIGHT } from './shared';

/** A single-select dropdown with its search field inside the opened menu. */
export default function SearchableDropdownSelect({
  value,
  onChange,
  options,
  placeholder = 'Select an option',
  searchPlaceholder = 'Search options...',
  noneLabel = 'Clear selection',
  emptyMessage = 'No options available',
  loading = false,
  onSearchChange,
  'aria-label': ariaLabel,
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuRect, setMenuRect] = useState({
    openUp: false,
    top: 0,
    bottom: 0,
    left: 0,
    width: 0,
    maxHeight: DROPDOWN_MAX_HEIGHT,
  });

  const triggerRef = useRef(null);
  const searchInputRef = useRef(null);
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const normalizedValue = value === null || value === undefined ? '' : String(value);

  const filteredOptions = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return options;
    return options.filter((option) => String(option.label).toLocaleLowerCase().includes(query));
  }, [options, search]);

  const visibleOptions = useMemo(
    () => [
      ...(normalizedValue ? [{ value: '', label: noneLabel }] : []),
      ...filteredOptions,
    ],
    [filteredOptions, noneLabel, normalizedValue],
  );

  const selectedOption = useMemo(
    () => options.find((option) => String(option.value) === normalizedValue) || null,
    [options, normalizedValue],
  );

  const updateRect = useCallback(() => {
    if (!triggerRef.current) return;
    setMenuRect(anchorDropdown(triggerRef.current, { desiredHeight: DROPDOWN_MAX_HEIGHT }));
  }, []);

  const closeMenu = useCallback((restoreFocus = false) => {
    setIsOpen(false);
    setSearch('');
    setActiveIndex(-1);
    onSearchChange?.('');
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, [onSearchChange]);

  const openMenu = () => {
    setSearch('');
    setActiveIndex(-1);
    onSearchChange?.('');
    updateRect();
    setIsOpen(true);
  };

  const selectOption = (option) => {
    onChange(option.value);
    closeMenu(true);
  };

  useEffect(() => {
    if (!isOpen) return undefined;
    updateRect();
    searchInputRef.current?.focus();
    window.addEventListener('scroll', updateRect, true);
    window.addEventListener('resize', updateRect);
    return () => {
      window.removeEventListener('scroll', updateRect, true);
      window.removeEventListener('resize', updateRect);
    };
  }, [isOpen, updateRect]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(true);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [closeMenu, isOpen]);

  useEffect(() => {
    if (!isOpen || activeIndex < 0) return;
    document.getElementById(`${baseId}-option-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, baseId, isOpen]);

  const handleSearchKeyDown = (event) => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && visibleOptions.length === 0) {
      event.preventDefault();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, visibleOptions.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index < 0 ? visibleOptions.length - 1 : index - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && activeIndex < visibleOptions.length) {
        selectOption(visibleOptions[activeIndex]);
      } else if (filteredOptions.length === 1) {
        selectOption(filteredOptions[0]);
      }
    }
  };

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <button
        ref={triggerRef}
        type="button"
        value={normalizedValue}
        role="combobox"
        aria-label={ariaLabel}
        aria-required="true"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-haspopup="listbox"
        onClick={() => (isOpen ? closeMenu() : openMenu())}
        style={{
          width: '100%',
          minWidth: 0,
          padding: '0.55rem 0.65rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
          background: 'var(--input-bg)',
          border: `1px solid ${isOpen ? 'var(--primary-color, var(--accent-color))' : 'var(--border-color)'}`,
          borderRadius: 8,
          color: 'var(--text-primary)',
          font: 'inherit',
          fontSize: '0.9rem',
          textAlign: 'left',
          cursor: 'pointer',
        }}
      >
        <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {selectedOption?.label || placeholder}
        </span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          style={{ flexShrink: 0, transform: isOpen ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s' }}
        />
      </button>

      {isOpen && createPortal(
        <>
          <div
            aria-hidden="true"
            onClick={() => closeMenu()}
            style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
          />
          <div
            style={{
              position: 'fixed',
              ...(menuRect.openUp ? { bottom: menuRect.bottom } : { top: menuRect.top }),
              left: menuRect.left,
              width: menuRect.width,
              maxHeight: menuRect.maxHeight,
              boxSizing: 'border-box',
              background: 'var(--popover-bg, var(--bg-color))',
              border: '1px solid var(--border-color)',
              borderRadius: 8,
              overflow: 'hidden',
              boxShadow: 'var(--shadow-lg, 0 12px 28px rgba(0,0,0,0.22))',
              zIndex: 10000,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ padding: '0.5rem', borderBottom: '1px solid var(--border-color)' }}>
              <div style={{ position: 'relative' }}>
                <Search
                  size={15}
                  aria-hidden="true"
                  style={{ position: 'absolute', left: '0.65rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }}
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={search}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder.replace(/\.\.\.$/, '')}
                  aria-controls={listboxId}
                  aria-activedescendant={activeIndex >= 0 ? `${baseId}-option-${activeIndex}` : undefined}
                  autoComplete="off"
                  onChange={(event) => {
                    const query = event.target.value;
                    setSearch(query);
                    setActiveIndex(-1);
                    onSearchChange?.(query);
                  }}
                  onKeyDown={handleSearchKeyDown}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '0.55rem 0.65rem 0.55rem 2rem',
                    background: 'var(--input-bg)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 6,
                    color: 'var(--text-primary)',
                    font: 'inherit',
                    fontSize: '0.85rem',
                  }}
                />
              </div>
            </div>

            <div
              id={listboxId}
              role="listbox"
              aria-label={ariaLabel || 'Options'}
              style={{ overflowY: 'auto', overflowX: 'hidden', minHeight: 0, flex: '1 1 auto' }}
            >
              {loading ? (
                <div role="status" style={{ padding: '0.75rem 1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                  Loading options...
                </div>
              ) : visibleOptions.length > 0 ? (
                <>
                  {visibleOptions.map((option, index) => {
                    const isSelected = String(option.value) === normalizedValue;
                    const isActive = index === activeIndex;
                    return (
                      <div
                        key={String(option.value) || 'clear-selection'}
                        id={`${baseId}-option-${index}`}
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => selectOption(option)}
                        onMouseEnter={() => setActiveIndex(index)}
                        style={{
                          padding: '0.65rem 0.8rem',
                          borderBottom: index < visibleOptions.length - 1 ? '1px solid var(--border-light, var(--border-color))' : 'none',
                          background: isActive ? 'var(--hover-bg, var(--subtle-bg))' : isSelected ? 'var(--subtle-bg-3)' : 'transparent',
                          color: 'var(--text-primary)',
                          fontSize: '0.88rem',
                          fontWeight: isSelected ? 600 : 400,
                          cursor: 'pointer',
                        }}
                      >
                        {option.label}
                      </div>
                    );
                  })}
                  {filteredOptions.length === 0 && search.trim() && (
                    <div style={{ padding: '0.65rem 0.8rem', color: 'var(--text-secondary)', textAlign: 'center', fontSize: '0.85rem' }}>
                      No matching options found
                    </div>
                  )}
                </>
              ) : (
                <div style={{ padding: '0.75rem 1rem', color: 'var(--text-secondary)', textAlign: 'center', fontSize: '0.85rem' }}>
                  {options.length ? 'No matching options found' : emptyMessage}
                </div>
              )}
            </div>
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
