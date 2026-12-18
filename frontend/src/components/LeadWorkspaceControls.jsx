import { useEffect, useRef, useState } from 'react';
import { Phone, Clock, ChevronDown, X, Trash2, Tags, ListChecks, Send, UserRound, SquareCheck } from 'lucide-react';
import { createPortal } from 'react-dom';
import ScrollableSelect from './ScrollableSelect';
import { LEAD_DIAL_STATUSES } from '../utils/leadDialStatuses';
import './LeadWorkspaceControls.css';

export function LeadCampaignDial({ campaigns, selectedIds, onSelection, onDial, disabled }) {
  const [open, setOpen] = useState(false);
  const [choosingStatuses, setChoosingStatuses] = useState(false);
  const [byStatus, setByStatus] = useState(false);
  function switchMode(next) {
    setByStatus(next);
    setChoosingStatuses(false);
    setStatuses([]);
  }
  const [statuses, setStatuses] = useState([]);
  const anchor = useRef(null);
  const popover = useRef(null);
  const [position, setPosition] = useState(null);
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current.getBoundingClientRect();
      const width = Math.min(300, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const preferredHeight = 520;
      const up = below < preferredHeight && above > below;
      const availableHeight = up ? above : below;
      setPosition({
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        ...(availableHeight < 220 ? { top: 8 } : up ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
        width,
        maxHeight: Math.min(preferredHeight, availableHeight < 220 ? window.innerHeight - 16 : availableHeight),
      });
    };
    const outside = (event) => { if (!anchor.current?.contains(event.target) && !popover.current?.contains(event.target)) setOpen(false); };
    const escape = (event) => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    place(); window.addEventListener('resize', place); window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <>
    <button ref={anchor} type="button" className="lead-workspace-dial" aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => { switchMode(false); setOpen(!open); }}><Phone size={14} /> Bulk dial <ChevronDown size={13} /></button>
    {open && position && createPortal(<div ref={popover} className="lead-workspace-popover lead-workspace-campaigns" style={{ position: 'fixed', zIndex: 1250, ...position }} role="dialog" aria-label="Bulk dial options">
      <div className="bulk-dial-modes" role="group" aria-label="Dial by">
        {['Choose campaigns', 'Choose status'].map((label, index) => <button key={label} type="button" aria-pressed={byStatus === Boolean(index)} onClick={() => { if (byStatus !== Boolean(index)) switchMode(Boolean(index)); }}>{label}</button>)}
      </div>
      {byStatus || choosingStatuses ? <>
        <div className="campaign-dial-scroll">
        <fieldset className="campaign-dial-statuses">
          <legend>Which lead statuses should we call?</legend>
          <p>{byStatus ? 'Calls matching leads across all pages using each lead’s assigned campaign.' : `${selectedIds.length} selected ${selectedIds.length === 1 ? 'campaign' : 'campaigns'}.`} Qualified leads are always excluded.</p>
          {LEAD_DIAL_STATUSES.map(({ value, label, detail }) => <label key={value}>
            <input type="checkbox" checked={statuses.includes(value)} onChange={(event) => setStatuses(current => event.target.checked ? [...current, value] : current.filter(status => status !== value))} />
            <span><strong>{label}</strong><small>{detail}</small></span>
          </label>)}
        </fieldset>
        </div>
        <div className="campaign-dial-footer">
          {!byStatus && <button type="button" className="btn-secondary" onClick={() => setChoosingStatuses(false)}>Back</button>}
          <button type="button" className="lead-workspace-dial" disabled={!statuses.length} onClick={() => { setOpen(false); anchor.current?.focus(); if (byStatus) onDial(statuses, true); else onDial(statuses); }}>{byStatus ? 'Start bulk calls' : 'Start campaign calls'}</button>
        </div>
      </> : <>
      <header><p>Includes eligible leads across every page.</p></header>
      <div className="campaign-dial-scroll">
      <div className="lead-workspace-campaign-list">{campaigns.length ? campaigns.map((campaign) => <label key={campaign.id}><input type="checkbox" checked={selectedIds.includes(String(campaign.id))} onChange={() => onSelection(selectedIds.includes(String(campaign.id)) ? selectedIds.filter((id) => id !== String(campaign.id)) : [...selectedIds, String(campaign.id)])} /><span>{campaign.name || `Campaign ${campaign.id}`}</span><small>{campaign.leadCount || 0}</small></label>) : <p>No campaigns available. Connect Callified and create a campaign first.</p>}</div>
      </div>
      <div className="campaign-dial-footer">
      <button type="button" className="lead-workspace-dial" disabled={!selectedIds.length} onClick={() => setChoosingStatuses(true)}>Choose lead statuses{selectedIds.length ? ` · ${selectedIds.length}` : ''}</button>
      </div>
      </>}
    </div>, document.body)}
  </>;
}

function LeadBulkTagPicker({ tags = [], tagColors = {}, disabled, onAddTags, onCreateTag, onDeleteTag }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState([]);
  const [createdTags, setCreatedTags] = useState([]);
  const [newTagName, setNewTagName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [deletedTagKeys, setDeletedTagKeys] = useState([]);
  const [deletingTag, setDeletingTag] = useState('');
  const triggerRef = useRef(null);
  const dialogRef = useRef(null);
  const [position, setPosition] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(280, Math.max(0, window.innerWidth - 16));
      const preferredHeight = 420;
      const below = Math.max(0, window.innerHeight - rect.bottom - 14);
      const above = Math.max(0, rect.top - 14);
      const openAbove = below < preferredHeight && above > below;
      const availableHeight = openAbove ? above : below;
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        width,
        maxHeight: Math.min(preferredHeight, availableHeight),
        ...(openAbove
          ? { bottom: window.innerHeight - rect.top + 6 }
          : { top: rect.bottom + 6 }),
      });
    };
    const outside = (event) => {
      if (!triggerRef.current?.contains(event.target) && !dialogRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const escape = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const toggle = (tag) => {
    setSelected((current) => current.includes(tag)
      ? current.filter((value) => value !== tag)
      : [...current, tag]);
  };
  const availableTags = [...tags, ...createdTags]
    .filter((tag, index, values) =>
      values.findIndex((value) => value.toLowerCase() === tag.toLowerCase()) === index)
    .filter((tag) => !deletedTagKeys.includes(tag.toLowerCase()));
  const createTag = async () => {
    const name = newTagName.trim();
    if (!name || creating || !onCreateTag) return;
    setCreating(true);
    setCreateError('');
    try {
      const created = await onCreateTag(name, '#6366f1');
      const createdName = String(created?.name || name).trim();
      if (createdName) {
        setDeletedTagKeys((current) => current.filter((key) => key !== createdName.toLowerCase()));
        setCreatedTags((current) => current.some((tag) => tag.toLowerCase() === createdName.toLowerCase())
          ? current
          : [...current, createdName]);
        setSelected((current) => current.some((tag) => tag.toLowerCase() === createdName.toLowerCase())
          ? current
          : [...current, createdName]);
      }
      setNewTagName('');
    } catch (error) {
      setCreateError(error?.message || 'Failed to create tag');
    } finally {
      setCreating(false);
    }
  };
  const deleteTag = async (tag) => {
    if (!onDeleteTag || deletingTag) return;
    setDeletingTag(tag);
    try {
      const deleted = await onDeleteTag(tag);
      if (deleted) {
        const key = tag.toLowerCase();
        setDeletedTagKeys((current) => current.includes(key) ? current : [...current, key]);
        setSelected((current) => current.filter((value) => value.toLowerCase() !== key));
      }
    } finally {
      setDeletingTag('');
    }
  };

  return <>
    <button
      ref={triggerRef}
      type="button"
      className="lead-selection-picker"
      aria-label="Add tags to selected leads"
      title="Add tags to selected leads"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={() => setOpen((current) => !current)}
    >
      <Tags size={14} /> <span className="lead-tag-action-text">Add tags</span><span className="lead-tablet-action-label">Add tag</span> <ChevronDown size={13} />
    </button>
    {open && position && createPortal(
      <div
        ref={dialogRef}
        role="dialog"
        aria-label="Add tags to selected leads"
        className="lead-workspace-popover lead-bulk-tag-picker"
        style={{ position: 'fixed', zIndex: 1250, boxSizing: 'border-box', overflow: 'auto', ...position }}
      >
        <strong>Add tags</strong>
        <p>Existing tags on the selected leads will be kept.</p>
        {onCreateTag && <div className="lead-bulk-tag-create" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <input
            className="input-field"
            type="text"
            aria-label="New tag name"
            placeholder="Create new tag"
            value={newTagName}
            maxLength={100}
            style={{ minWidth: 0, flex: 1 }}
            onChange={(event) => setNewTagName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void createTag();
              }
            }}
          />
          <button className="btn-secondary" type="button" style={{ padding: '0.6rem 0.75rem' }} onClick={() => void createTag()} disabled={!newTagName.trim() || creating}>
            {creating ? 'Creatingâ€¦' : 'Create tag'}
          </button>
        </div>}
        {createError && <small className="lead-bulk-tag-error" role="alert">{createError}</small>}
        <div className="lead-bulk-tag-options" style={{ maxHeight: 220, overflow: 'auto', marginTop: 8 }}>
          {availableTags.map((tag) => <div className="lead-bulk-tag-option" style={{ display: 'flex', alignItems: 'center', gap: 6 }} key={tag}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
              <input
                type="checkbox"
                checked={selected.includes(tag)}
                onChange={() => toggle(tag)}
              />
              <span className="lead-bulk-tag-swatch" style={{ width: 10, height: 10, borderRadius: '50%', flex: '0 0 10px', background: tagColors[tag.toLowerCase()] }} />
              <span>{tag}</span>
            </label>
            {onDeleteTag && <button
              type="button"
              className="lead-bulk-tag-delete"
              style={{ color: 'var(--danger-color)' }}
              aria-label={`Delete saved tag ${tag}`}
              title={`Delete saved tag ${tag}`}
              disabled={Boolean(deletingTag)}
              onClick={() => void deleteTag(tag)}
            >
              <Trash2 size={13} />
            </button>}
          </div>)}
          {availableTags.length === 0 && <small>No saved tags yet. Create one above.</small>}
        </div>
        <div className="lead-bulk-tag-actions" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
          <button className="btn-secondary" type="button" style={{ padding: '0.6rem 0.75rem' }} onClick={() => { setOpen(false); setSelected([]); }}>Cancel</button>
          <button
            type="button"
            className="lead-workspace-dial"
            style={{ padding: '8px 0.75rem' }}
            disabled={selected.length === 0}
            onClick={() => {
              const next = [...selected];
              setOpen(false);
              setSelected([]);
              onAddTags(next);
            }}
          >
            Add tags
          </button>
        </div>
      </div>,
      document.body,
    )}
  </>;
}

export function LeadSelectionBar({ inline = false, iconOnlyDelete = false, progress, count, totalResults, selectingAll, onSelectAll, canDial, canUpdate, canDelete, busy, staff = [], campaigns = [], tags = [], tagColors = {}, onClear, onDial, onSchedule, onAssignStaff, onAssignCampaign, onAddTags, onCreateTag, onDeleteTag, onDelete }) {
  const exceedsDialLimit = count > 1000;
  const actionsDisabled = busy || selectingAll;
  const bar = <div className={`lead-selection-bar${inline ? " lead-selection-bar--inline" : ""}`} role="toolbar" aria-label="Selected lead actions">
    <strong aria-live="polite"><SquareCheck className="lead-tablet-action-icon" size={14} /><span className="lead-selection-count-text">{count} selected</span></strong>
    {(selectingAll || totalResults > count) && <button type="button" title={selectingAll ? 'Selecting all results' : `Select all ${totalResults} results`} aria-label={selectingAll ? 'Selecting all results' : `Select all ${totalResults} results`} onClick={onSelectAll} disabled={actionsDisabled}><ListChecks className="lead-tablet-action-icon" size={14} /><span className="lead-select-all-text">{selectingAll ? 'Selecting all results…' : `Select all ${totalResults} results`}</span><span className="lead-tablet-action-label">Select all</span></button>}
    {progress && <div className="lead-bulk-progress" role="status"><span>Updating {progress.done} / {progress.total}</span><div role="progressbar" aria-label="Bulk action progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}><span style={{ width: `${Math.min(100, progress.total ? progress.done / progress.total * 100 : 0)}%` }} /></div></div>}
    <button type="button" aria-label="Clear lead selection" title="Clear selection" onClick={onClear} disabled={busy}><X size={15} /><span className="lead-tablet-action-label">Clear</span></button>
    <span className="lead-selection-divider" />
    {canDial && <button type="button" className="lead-workspace-dial" title="Dial selected leads" onClick={onDial} disabled={actionsDisabled || exceedsDialLimit}><Phone size={14} /><span>Dial</span></button>}
    {canDial && onSchedule && <button type="button" title="Schedule selected leads" onClick={onSchedule} disabled={actionsDisabled || exceedsDialLimit}><Clock size={14} /><span>Schedule</span></button>}
    {canDial && exceedsDialLimit && <small className="lead-selection-limit">Dial and Schedule support up to 1,000 selected leads.</small>}
    {canUpdate && <>
      <ScrollableSelect ariaLabel="Assign campaign to selected leads" title="Assign campaign to selected leads" containerStyle={{ flex: "0 0 auto" }} className="lead-selection-picker" value="" placeholder="Assign campaign" tabletIcon={<Send size={14} />} tabletLabel="Campaign" options={[{ value: '__clear', label: 'No campaign' }, ...campaigns.map((campaign) => ({ value: String(campaign.id), label: campaign.name || `Campaign ${campaign.id}` }))]} onChange={(value) => onAssignCampaign(value === '__clear' ? null : value)} disabled={actionsDisabled} width={155} />
      {onAddTags && <LeadBulkTagPicker tags={tags} tagColors={tagColors} onAddTags={onAddTags} onCreateTag={onCreateTag} onDeleteTag={onDeleteTag} disabled={actionsDisabled} />}
      <ScrollableSelect ariaLabel="Assign staff to selected leads" title="Assign staff to selected leads" className="lead-selection-picker" value="" placeholder="Assign to staff" tabletIcon={<UserRound size={14} />} tabletLabel="Add staff" options={[{ value: '__clear', label: 'Unassigned' }, ...staff.map((member) => ({ value: String(member.id), label: member.name || member.email }))]} onChange={(value) => onAssignStaff(value === '__clear' ? null : value)} disabled={actionsDisabled} width={140} />
    </>}
    {canDelete && <><span className="lead-selection-divider" /><button type="button" className="lead-selection-delete" title="Delete selected leads" aria-label={iconOnlyDelete ? 'Delete selected leads' : undefined} onClick={onDelete} disabled={actionsDisabled}><Trash2 size={14} /> {!iconOnlyDelete && 'Delete'}<span className="lead-tablet-action-label" aria-hidden="true">Delete</span></button></>}
  </div>;
  return inline ? bar : createPortal(bar, document.body);
}
