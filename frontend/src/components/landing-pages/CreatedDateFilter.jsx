import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Calendar, CalendarRange, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { DATE_FILTER_OPTIONS, EMPTY_DATE_FILTER } from '../wellness/DateRangeFilter';
import { formatLandingPageDate } from '../../utils/landingPageUtils';

const dateKey = date => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
const formatKey = key => formatLandingPageDate(key + 'T12:00:00');
const label = option => option.value === 'custom' ? 'Custom range' : option.label[0] + option.label.slice(1).toLowerCase();

export default function CreatedDateFilter({ value, onChange, fieldLabel = 'Created', inputId }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [range, setRange] = useState(['', '']);
  const [month, setMonth] = useState(new Date());
  const root = useRef(null);
  const trigger = useRef(null);
  const panel = useRef(null);
  const [start, end] = range;
  const year = month.getFullYear(), m = month.getMonth();
  const first = new Date(year, m, 1), days = new Date(year, m + 1, 0).getDate();
  const selected = value.preset === 'custom' ? formatKey(value.start) + ' to ' + formatKey(value.end) : label(DATE_FILTER_OPTIONS.find(o => o.value === value.preset));

  function close() { setOpen(false); trigger.current?.focus(); }
  function apply(next) { onChange(next); close(); }
  function toggle() {
    setCustom(value.preset === 'custom');
    setRange([value.start, value.end]);
    setMonth(value.start ? new Date(value.start + 'T12:00:00') : new Date());
    setOpen(!open);
  }
  useEffect(() => {
    if (!open) return;
    const outside = e => { if (!root.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    function align() {
      const left = root.current.getBoundingClientRect().left;
      panel.current.style.left = Math.min(0, window.innerWidth - 12 - left - panel.current.offsetWidth) + 'px';
    }
    align();
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, [open, custom]);

  return <div className="lp-date" ref={root} onKeyDown={e => { if (open && e.key === 'Escape') close(); }}
    onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    {inputId ? <button id={inputId} type="button" className="input-field" ref={trigger}
      style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', textAlign: 'left' }}
      aria-label={fieldLabel + ' ' + selected} aria-expanded={open} onClick={toggle}>
      {selected}<ChevronDown size={14} aria-hidden="true" />
    </button> : <button className="lp-pill" ref={trigger} aria-expanded={open} onClick={toggle}><Calendar size={16} /> {fieldLabel} <strong>{selected}</strong><ChevronDown size={16} /></button>}
    {open && <div className={inputId ? 'lp-manager' : undefined} style={inputId ? { minHeight: 0, padding: 0 } : undefined}><div className="lp-popover" data-expanded={custom} ref={panel} role="group" aria-label={fieldLabel + (fieldLabel.endsWith('date') ? ' filter' : ' date filter')}>
      <div className="lp-range-options">
        <div className="lp-caption">Quick ranges</div>
        <div className="lp-presets" role="group" aria-label="Quick ranges">
          {DATE_FILTER_OPTIONS.filter(option => option.value !== 'custom').map(option =>
            <button key={option.value} aria-pressed={!custom && value.preset === option.value}
              onClick={() => apply({ ...EMPTY_DATE_FILTER, preset: option.value })}>{label(option)}</button>)}
        </div>
        <button className="lp-custom-range" aria-pressed={custom} aria-expanded={custom} onClick={() => setCustom(true)}>
          <CalendarRange size={16} aria-hidden="true" /> Custom range
        </button>
      </div>
      {custom && <div className="lp-calendar">
        <div className="lp-month"><button aria-label="Previous month" onClick={() => setMonth(new Date(year, m - 1, 1))}><ChevronLeft size={16}/></button>
          <strong>{month.toLocaleDateString('en-GB', { month:'long', year:'numeric' })}</strong>
          <button aria-label="Next month" onClick={() => setMonth(new Date(year, m + 1, 1))}><ChevronRight size={16}/></button></div>
        <div className="lp-days">{['Mo','Tu','We','Th','Fr','Sa','Su'].map(d => <small key={d}>{d}</small>)}
          {Array.from({length:(first.getDay()+6)%7}, (_,i) => <span key={'blank'+i}/>)}
          {Array.from({length:days}, (_,i) => {
            const date = new Date(year,m,i+1), key = dateKey(date);
            return <div key={key} data-range={end && key >= start && key <= end ? key === start ? 'start' : key === end ? 'end' : 'inside' : undefined}>
              <button aria-label={date.toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric'})}
                aria-current={key === dateKey(new Date()) ? 'date' : undefined} aria-pressed={key === start || key === end}
                onClick={() => setRange(!start || end ? [key,''] : [start,key].sort())}>{i+1}</button>
            </div>;
          })}
        </div>
        <p aria-live="polite">{!start ? 'Select a start date' : end ? formatKey(start)+' to '+formatKey(end) : 'From '+formatKey(start)+'. Now pick an end date.'}</p>
        <div className="lp-actions"><button onClick={() => apply(EMPTY_DATE_FILTER)}>Clear</button><button className="lp-primary" disabled={!end} onClick={() => apply({preset:'custom',start,end})}>Apply</button></div>
      </div>}
    </div></div>}
  </div>;
}
