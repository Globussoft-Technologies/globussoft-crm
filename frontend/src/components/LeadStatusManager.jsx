import { useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, GripVertical, Plus, Trash2, X } from 'lucide-react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { LEAD_STATUS_SETTING_KEY, LEAD_STATUSES_CHANGED, normalizeLeadStatusStages } from '../hooks/useGenericLeadStatuses';
import './contact/ContactProfile.css';
import './LeadStatusManager.css';

const restrictToVerticalAxis = ({ transform }) => ({ ...transform, x: 0 });

function SortableLeadStage({ stage, disabled, highlighted, children }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: stage.id, disabled });
  return (
    <div
      ref={setNodeRef}
      className={`cp-stage-manager-row${highlighted ? ' cp-status-manager-new-stage' : ''}${isDragging ? ' cp-status-manager-dragging' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
    >
      {children({ attributes, listeners, setActivatorNodeRef })}
    </div>
  );
}

export default function LeadStatusManager({ stages, scope, onClose }) {
  const [draft, setDraft] = useState(() => structuredClone(stages));
  const [saving, setSaving] = useState(false);
  const [highlightedStageId, setHighlightedStageId] = useState(null);
  const [draggingStageId, setDraggingStageId] = useState(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const pendingOptionId = useRef(null);
  const notify = useNotify();
  const dialogRef = useRef(null);
  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.focus();
    return () => previousFocus?.focus?.();
  }, []);
  useEffect(() => {
    if (!pendingOptionId.current) return;
    const input = Array.from(dialogRef.current?.querySelectorAll('[data-option-id]') || [])
      .find((element) => element.dataset.optionId === pendingOptionId.current);
    if (!input) return;
    input.closest('.cp-stage-manager-row')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    input.focus({ preventScroll: true });
    pendingOptionId.current = null;
  }, [draft]);
  const move = (from, to) => setDraft((current) => {
    const next = [...current];
    next.splice(to, 0, next.splice(from, 1)[0]);
    return next;
  });
  const finishDrag = ({ active, over }) => {
    setDraggingStageId(null);
    if (saving || !over || active.id === over.id) return;
    setDraft((current) => {
      const from = current.findIndex((stage) => stage.id === active.id);
      const to = current.findIndex((stage) => stage.id === over.id);
      return from < 0 || to < 0 ? current : arrayMove(current, from, to);
    });
    setHighlightedStageId(active.id);
  };
  const updateOption = (stageIndex, optionIndex, changes) => setDraft((current) => current.map((stage, index) => index !== stageIndex ? stage : {
    ...stage, options: stage.options.map((option, index) => index !== optionIndex ? option : { ...option, ...changes }),
  }));
  const newOption = () => ({ id: `lead-status-${crypto.randomUUID()}`, label: '', backend: '', negative: false });
  const addStatus = (stageIndex = null) => {
    const option = newOption();
    pendingOptionId.current = option.id;
    setHighlightedStageId(stageIndex === null ? option.id : draft[stageIndex].id);
    setDraft((current) => stageIndex === null
      ? [...current, { id: option.id, title: '', options: [option] }]
      : current.map((stage, index) => index !== stageIndex ? stage : { ...stage, options: [...stage.options, option] }));
  };
  const deleteStatus = async (stage, option = null) => {
    const names = (option ? [option] : stage.options).map((item) => item.label.trim() || 'Unnamed status').join(' / ');
    const confirmed = await notify.confirm({
      title: !option && stage.options.length > 1 ? 'Delete status stage' : 'Delete status',
      message: `Delete "${names}"? Existing leads keep their saved status. This change applies when you save statuses.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
      destructive: true,
    });
    if (!confirmed) return;
    setDraft((current) => option
      ? current.map((item) => item.id !== stage.id || item.options.length <= 1 ? item : { ...item, options: item.options.filter((value) => value.id !== option.id) })
      : current.length > 1 ? current.filter((item) => item.id !== stage.id) : current);
  };
  const save = async () => {
    const cleaned = draft.map((stage) => ({
      id: stage.id,
      title: stage.options.map((option) => option.label.trim()).join(' / '),
      options: stage.options.map((option) => ({
        id: option.id,
        label: option.label.trim(),
        // Keep custom names distinct from legacy CRM aliases such as Junk.
        status: option.backend || (/^(new|lead|prospect|customer|junk)$/i.test(option.label.trim()) ? option.id : option.label.trim()),
        negative: option.negative,
      })),
    }));
    const options = cleaned.flatMap((stage) => stage.options);
    if (options.some((option) => !option.label || option.label.length > 80) || cleaned.some((stage) => stage.title.length > 80)) {
      notify.error('Give every status a name of up to 80 characters. Grouped names must fit within 80 characters.');
      return;
    }
    const names = new Set();
    for (const option of options) {
      const name = option.label.toLowerCase();
      if (names.has(name)) {
        notify.error(`The status “${option.label}” already exists. Please choose a different name.`);
        return;
      }
      names.add(name);
    }
    const savedStatuses = new Map();
    for (const option of options) {
      const value = option.status.toLowerCase();
      if (savedStatuses.has(value)) {
        notify.error(`“${option.label}” and “${savedStatuses.get(value)}” refer to the same status. Remove one and use “Add status” to create a separate status.`);
        return;
      }
      savedStatuses.set(value, option.label);
    }
    setSaving(true);
    try {
      await fetchApi(`/api/tenant-settings/${LEAD_STATUS_SETTING_KEY}`, { method: 'PUT', silent: true, body: JSON.stringify({ value: JSON.stringify(cleaned), category: 'leads' }) });
      window.dispatchEvent(new CustomEvent(LEAD_STATUSES_CHANGED, { detail: { scope, stages: normalizeLeadStatusStages(cleaned) } }));
      notify.success('Lead statuses updated.');
      onClose();
    } catch (err) {
      notify.error(err.message || 'Could not save lead statuses. Please try again.');
    } finally { setSaving(false); }
  };
  return (
    <div className="cp-overlay" onClick={() => { if (!saving) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className="cp-modal cp-lifecycle-modal cp-stage-manager cp-lead-status-manager" role="dialog" aria-modal="true" aria-label="Customize lead statuses" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
        if (event.key === 'Escape' && !saving && !draggingStageId) { event.stopPropagation(); onClose(); }
        if (event.key === 'Tab') {
          const controls = Array.from(dialogRef.current.querySelectorAll('button, input')).filter((element) => !element.disabled && !element.matches(':disabled'));
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (!first) { event.preventDefault(); return; }
          if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      }}>
        <div className="cp-stage-manager-head">
          <div className="cp-stage-manager-title"><div><strong>Customize lead statuses</strong><p>Drag stages to change their position. Changes apply to your team’s generic CRM leads.</p></div></div>
          <button type="button" className="cp-icon-btn" aria-label="Close status editor" disabled={saving} onClick={onClose}><X size={16} /></button>
        </div>
        <p className="cp-status-manager-note">Deleting a status removes it from the choices. Existing leads keep their saved status.</p>
        <fieldset className="cp-status-manager-fieldset" disabled={saving}>
          <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis]} onDragStart={({ active }) => setDraggingStageId(active.id)} onDragEnd={finishDrag} onDragCancel={() => setDraggingStageId(null)} accessibility={{ screenReaderInstructions: { draggable: 'To pick up a stage, press Space. Use the arrow keys to change its position. Press Space again to drop it, or Escape to cancel.' } }}>
          <SortableContext items={draft.map((stage) => stage.id)} strategy={verticalListSortingStrategy}>
          <div className="cp-stage-manager-list">
            {draft.map((stage, index) => (
              <SortableLeadStage key={stage.id} stage={stage} disabled={saving} highlighted={highlightedStageId === stage.id}>
              {({ attributes, listeners, setActivatorNodeRef }) => <>
                <div className="cp-stage-manager-order">
                  <button ref={setActivatorNodeRef} type="button" className="cp-icon-btn cp-status-manager-drag-handle" {...attributes} {...listeners} disabled={saving} aria-label={`Drag stage ${stage.options.map((option) => option.label).join(' / ') || 'new status'}`} title="Drag to reorder stage"><GripVertical size={17} /></button>
                  <span className="cp-stage-manager-number">{index + 1}</span><div className="cp-stage-manager-move">
                  <button type="button" className="cp-icon-btn" aria-label={`Move ${stage.options.map((option) => option.label).join(' / ') || 'new status'} up`} disabled={index === 0} onClick={() => move(index, index - 1)}><ChevronUp size={14} /></button>
                  <button type="button" className="cp-icon-btn" aria-label={`Move ${stage.options.map((option) => option.label).join(' / ') || 'new status'} down`} disabled={index === draft.length - 1} onClick={() => move(index, index + 1)}><ChevronDown size={14} /></button>
                </div></div>
                <div className="cp-stage-manager-fields">
                  {stage.options.map((option, optionIndex) => (
                    <div className="cp-stage-manager-outcome" key={option.id}>
                      <label className="cp-stage-manager-field"><span>Status name</span><input className="cp-input" data-option-id={option.id} aria-label={`Stage ${index + 1} status ${optionIndex + 1} name`} maxLength={80} value={option.label} onChange={(event) => updateOption(index, optionIndex, { label: event.target.value })} /></label>
                      <label className="cp-status-manager-negative"><input type="checkbox" checked={option.negative} onChange={(event) => updateOption(index, optionIndex, { negative: event.target.checked })} /> Requires a reason</label>
                      {stage.options.length > 1 && <button type="button" className="cp-icon-btn" aria-label={`Delete status ${option.label}`} onClick={() => deleteStatus(stage, option)}><Trash2 size={14} /></button>}
                    </div>
                  ))}
                  {stage.options.length < 5 && <button type="button" className="cp-stage-manager-add-condition" onClick={() => addStatus(index)}><Plus size={13} /> Add status to this stage</button>}
                </div>
                <button type="button" className="cp-icon-btn cp-stage-manager-delete" aria-label={`Delete stage ${stage.options.map((option) => option.label).join(' / ') || 'new status'}`} disabled={draft.length === 1} onClick={() => deleteStatus(stage)}><Trash2 size={15} /></button>
              </>}
              </SortableLeadStage>
            ))}
          </div>
          </SortableContext>
          </DndContext>
          <div className="cp-stage-manager-footer"><button type="button" className="cp-action-btn" disabled={draft.length >= 20} onClick={() => addStatus()}><Plus size={13} /> Add status</button><div className="cp-btn-row">
            <button type="button" className="cp-action-btn" onClick={onClose}>Cancel</button>
            <button type="button" className="cp-action-btn cp-action-primary" onClick={save}>{saving ? 'Saving…' : 'Save statuses'}</button>
          </div></div>
        </fieldset>
      </div>
    </div>
  );
}
