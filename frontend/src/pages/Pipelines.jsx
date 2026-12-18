import { useState, useEffect, useContext, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ArrowDown, ChevronDown, GitBranch, Plus, Edit, Trash2, Check, Star, X } from 'lucide-react';
import { fetchApi } from '../utils/api';
import { useNotify } from '../utils/notify';
import { AuthContext } from '../appContexts';
import PipelineStagesManager from '../components/PipelineStagesManager';
import PageHeaderInfo from '../components/PageHeaderInfo';

const emptyForm = { name: '', description: '', isDefault: false };
const DEFAULT_PIPELINE_STAGE_NAMES = new Set(['new', 'contacted', 'qualified', 'proposal', 'negotiation', 'won', 'lost']);
const isRequiredStage = (stage) => ['new', 'contacted', 'qualified', 'proposal', 'negotiation', 'won', 'lost'].includes(String(stage?.name || '').trim().toLowerCase());

function filterDefaultPipelineStages(rows, shouldFilter) {
  if (!shouldFilter) return Array.isArray(rows) ? rows : [];
  return (Array.isArray(rows) ? rows : []).filter((stage) => (
    DEFAULT_PIPELINE_STAGE_NAMES.has(String(stage?.name || '').trim().toLowerCase())
  ));
}

const Pipelines = () => {
  const notify = useNotify();
  const { tenant } = useContext(AuthContext) || {};
  const isGeneric = !tenant?.vertical || tenant.vertical === 'generic';
  const [pipelines, setPipelines] = useState([]);
  const [pipelineStages, setPipelineStages] = useState({});
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState(null); // null = create, object = edit
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [nameError, setNameError] = useState('');
  const [stages, setStages] = useState([]);
  const [availableStages, setAvailableStages] = useState([]);
  const [loadingStages, setLoadingStages] = useState(false);
  const [editingStageId, setEditingStageId] = useState(null);
  const [originalStages, setOriginalStages] = useState([]);
  const [existingStagePickerOpen, setExistingStagePickerOpen] = useState(false);
  const [existingStageSearch, setExistingStageSearch] = useState('');
  const existingStagePickerRef = useRef(null);

  const fetchPipelines = useCallback(() => {
    setLoading(true);
    const ensureDefault = isGeneric
      ? fetchApi('/api/pipelines/ensure-default', { method: 'POST' }).catch(() => null)
      : Promise.resolve(null);
    ensureDefault.then(() => fetchApi('/api/pipelines'))
      .then(async (data) => {
        const nextPipelines = Array.isArray(data) ? data : [];
        setPipelines(nextPipelines);
        if (isGeneric) {
          const stageEntries = await Promise.all(nextPipelines.map(async (pipeline) => {
            try {
              const rows = await fetchApi(`/api/pipeline_stages?pipelineId=${pipeline.id}`);
              return [pipeline.id, Array.isArray(rows) ? rows.sort((a, b) => (a.position ?? 0) - (b.position ?? 0)) : []];
            } catch (_error) {
              return [pipeline.id, []];
            }
          }));
          setPipelineStages(Object.fromEntries(stageEntries));
        } else {
          setPipelineStages({});
        }
        setLoading(false);
      })
      .catch((e) => {
        setError(e.message || 'Failed to load pipelines');
        setLoading(false);
      });
  }, [isGeneric]);

  useEffect(() => { fetchPipelines(); }, [fetchPipelines]);

  const openCreate = () => {
    setEditing(null);
    setStages([]);
    setAvailableStages([]);
    setOriginalStages([]);
    setLoadingStages(true);
    setEditingStageId(null);
    fetchApi('/api/pipeline_stages?reusable=true').then((data) => setAvailableStages(filterDefaultPipelineStages(data, isGeneric && pipelines.length === 1))).catch(() => setAvailableStages([])).finally(() => setLoadingStages(false));
    setForm(emptyForm);
    setError('');
    setNameError('');
    setShowModal(true);
  };

  const openEdit = (p) => {
    setEditing(p);
    setStages([]);
    setAvailableStages([]);
    setLoadingStages(true);
    setEditingStageId(null);
    Promise.all([
      fetchApi(`/api/pipeline_stages?pipelineId=${p.id}`),
      fetchApi('/api/pipeline_stages?reusable=true'),
    ]).then(([stageData, reusableData]) => {
      const loadedStages = Array.isArray(stageData) ? stageData : [];
      setStages(loadedStages);
      setOriginalStages(loadedStages);
      setAvailableStages(filterDefaultPipelineStages(reusableData, isGeneric && p.isDefault));
    }).catch((e) => {
      setStages([]);
      setAvailableStages([]);
      setError(e.message || 'Failed to load pipeline stages');
    }).finally(() => setLoadingStages(false));
    setForm({ name: isGeneric ? (p.name || '').slice(0, 30) : p.name || '', description: p.description || '', isDefault: !!p.isDefault });
    setError('');
    setNameError('');
    setShowModal(true);
  };

  const closeModal = () => {
    setShowModal(false);
    setEditing(null);
    setForm(emptyForm);
    setError('');
    setNameError('');
    setStages([]);
    setAvailableStages([]);
    setOriginalStages([]);
    setLoadingStages(false);
    setEditingStageId(null);
    setExistingStagePickerOpen(false);
    setExistingStageSearch('');
  };

  const addExistingStage = (event) => {
    const stageId = Number(event.target.value);
    event.target.value = '';
    const selected = availableStages.find((stage) => String(stage.id) === String(stageId));
    if (!selected) return;
    const selectedName = String(selected.name || '').trim().toLowerCase();
    if (!stageId || stages.some((stage) => String(stage.id) === String(stageId) || String(stage.name || '').trim().toLowerCase() === selectedName)) return;
    setStages((current) => [...current, { ...selected, isExisting: true }]);
  };

  const addStage = () => {
    setStages((current) => isGeneric
      ? [...current, { name: '', color: '#3b82f6' }]
      : [...current, { name: '', color: '#3b82f6' }]);
  };

  const moveStage = (index, direction) => {
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= stages.length) return;
    setStages((current) => {
      const reordered = [...current];
      [reordered[index], reordered[nextIndex]] = [reordered[nextIndex], reordered[index]];
      return reordered;
    });
  };

  const updateStage = (stage, name) => {
    const value = name.trim();
    if (!stage.id) {
      setEditingStageId(null);
      return;
    }
    setStages((current) => current.map((item) => item.id === stage.id ? { ...item, name: value } : item));
    setEditingStageId(null);
  };

  const removeStage = (_stage, stageIndex) => {
    if (isGeneric && editing?.isDefault && isRequiredStage(_stage)) return;
    if (stages.length <= 1) { setError('A pipeline must contain at least one stage.'); return; }
    setStages((current) => current.filter((item, itemIndex) => itemIndex !== stageIndex));
  };

  const handleSave = async () => {
    if (!form.name.trim()) { setError('Pipeline name is required'); return; }
    if (isGeneric && form.name.length > 30) { setNameError('Pipeline name cannot exceed 30 characters.'); setError(''); return; }
    if (isGeneric && !/^[A-Za-z ]+$/.test(form.name.trim())) { setError('Pipeline name can contain only letters and spaces.'); return; }
    const normalizedPipelineName = form.name.trim().toLowerCase();
    if (pipelines.some((pipeline) => pipeline.id !== editing?.id && String(pipeline.name || '').trim().toLowerCase() === normalizedPipelineName)) {
      setError('A pipeline with this name already exists. Please choose a different name.');
      return;
    }
    if (!editing && stages.length === 0) { setError('Add at least one stage before creating a pipeline.'); return; }
    if (stages.some((stage) => !stage.name.trim())) { setError('Stage name is required.'); return; }
    const stageNames = stages.map((stage) => stage.name.trim().toLowerCase());
    if (new Set(stageNames).size !== stageNames.length) { setError('A pipeline cannot contain the same stage more than once.'); return; }
    if (stages.some((stage) => !stage.id && availableStages.some((existing) => existing.name.trim().toLowerCase() === stage.name.trim().toLowerCase()))) {
      setError('This stage already exists. Select the existing stage instead of creating a duplicate.');
      return;
    }
    setSaving(true);
    setError('');
    const addedStageCount = stages.filter((stage) => !stage.id).length;
    try {
      if (editing) {
        await fetchApi(`/api/pipelines/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ name: form.name, description: form.description }),
        });
        // If user toggled default ON during edit, fire set-default separately
        if (form.isDefault && !editing.isDefault) {
          await fetchApi(`/api/pipelines/${editing.id}/set-default`, { method: 'POST' });
        }

        const originalById = new Map(originalStages.filter((stage) => stage.id).map((stage) => [stage.id, stage]));
        const persistedStages = [];
        for (const [position, stage] of stages.entries()) {
          const name = stage.name.trim();
          const original = originalById.get(stage.id);
          let persisted = stage;
          if (!stage.id) {
            persisted = await fetchApi('/api/pipeline_stages', {
              method: 'POST',
              body: JSON.stringify({ pipelineId: editing.id, name, color: stage.color, position }),
            });
          } else if (!original) {
            persisted = await fetchApi('/api/pipeline_stages', {
              method: 'POST',
              body: JSON.stringify({ pipelineId: editing.id, stageId: stage.id, position }),
            });
          } else if (original.name !== name || original.color !== stage.color) {
            persisted = await fetchApi(`/api/pipeline_stages/${stage.id}`, {
              method: 'PUT',
              body: JSON.stringify({ name, color: stage.color, position }),
            });
          }
          persistedStages.push({ ...persisted, id: persisted.id, position });
        }

        const retainedIds = new Set(stages.filter((stage) => stage.id).map((stage) => stage.id));
        await Promise.all(originalStages
          .filter((stage) => stage.id && !retainedIds.has(stage.id))
          .map((stage) => fetchApi(`/api/pipeline_stages/${stage.id}?pipelineId=${editing.id}`, { method: 'DELETE' })));
        if (persistedStages.length) {
          await fetchApi('/api/pipeline_stages/reorder', {
            method: 'PUT',
            body: JSON.stringify({ pipelineId: editing.id, stages: persistedStages.map((stage, position) => ({ id: stage.id, position })) }),
          });
        }
      } else {
        await fetchApi('/api/pipelines', {
          method: 'POST',
          body: JSON.stringify({
            ...form,
            stages: stages.map((stage) => (stage.id
              ? { stageId: stage.id }
              : { name: stage.name.trim(), color: stage.color })),
          }),
        });
      }
      if (isGeneric && addedStageCount > 0) {
        notify.success(addedStageCount === 1 ? 'Stage added successfully' : 'Stages added successfully');
      }
      closeModal();
      fetchPipelines();
    } catch (e) {
      setError(e.message || 'Save failed');
    }
    setSaving(false);
  };

  const handleSetDefault = async (id) => {
    try {
      await fetchApi(`/api/pipelines/${id}/set-default`, { method: 'POST' });
      fetchPipelines();
    } catch (e) {
      notify.error(e.message || 'Failed to set default');
    }
  };

  const handleRemoveDefault = async (id) => {
    try {
      await fetchApi(`/api/pipelines/${id}/remove-default`, { method: 'POST' });
      fetchPipelines();
    } catch (e) {
      notify.error(e.message || 'Failed to remove default pipeline');
    }
  };

  const handleDelete = async (p) => {
    if (!await notify.confirm({
      title: 'Delete pipeline',
      message: `Delete pipeline "${p.name}"? This cannot be undone.`,
      confirmText: 'Delete',
      destructive: true,
    })) return;
    try {
      await fetchApi(`/api/pipelines/${p.id}`, { method: 'DELETE' });
      fetchPipelines();
    } catch (e) {
      notify.error(e.message || 'Delete failed');
    }
  };

  const selectedStageIds = new Set(stages.map((stage) => String(stage.id)).filter(Boolean));
  const selectedStageNames = new Set(stages.map((stage) => String(stage.name || '').trim().toLowerCase()).filter(Boolean));
  const unselectedStages = availableStages.filter((stage) => !selectedStageIds.has(String(stage.id)) && !selectedStageNames.has(String(stage.name || '').trim().toLowerCase()));
  const filteredExistingStages = unselectedStages.filter((stage) => String(stage.name || '').toLowerCase().includes(existingStageSearch.trim().toLowerCase()));
  const stageSelectDisabled = loadingStages || unselectedStages.length === 0;
  const stageSelectHint = loadingStages
    ? 'Loading existing stages...'
    : availableStages.length > 0
      ? 'All existing stages are already selected.'
      : 'No existing stages are available.';

  useEffect(() => {
    if (!existingStagePickerOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (!existingStagePickerRef.current?.contains(event.target)) setExistingStagePickerOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [existingStagePickerOpen]);

  return (
    <div className={isGeneric ? 'generic-pipelines-page' : undefined} style={{ padding: '2rem', animation: 'fadeIn 0.3s ease' }}>
      {isGeneric && (
        <style>{`
          .generic-pipeline-card,
          .generic-pipeline-card:hover,
          .generic-pipeline-modal,
          .generic-pipeline-modal:hover {
            transform: none !important;
            box-shadow: none !important;
            border-color: var(--border-color) !important;
            transition: none !important;
          }
          .generic-pipeline-card::before,
          .generic-pipeline-card:hover::before,
          .generic-pipeline-modal::before,
          .generic-pipeline-modal:hover::before {
            display: none !important;
          }
        `}</style>
      )}
      {/* Header */}
      <header className="generic-pipelines-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: isGeneric ? '0.75rem' : '2rem' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <GitBranch size={24} style={{ color: 'var(--accent-color)' }} />
            <div>
              <div className={isGeneric ? 'generic-pipelines-header__title' : undefined} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <h2 style={{ fontSize: '1.5rem', fontWeight: 'bold', lineHeight: isGeneric ? '1.5rem' : undefined }}>Sales Pipelines</h2>
                {isGeneric && <PageHeaderInfo popover description="Manage multiple deal pipelines for different sales workflows." />}
              </div>
              {!isGeneric && (
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                  Manage multiple deal pipelines for different sales workflows.
                </p>
              )}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button
            className={`btn-primary${isGeneric ? ' generic-pipelines-header__create' : ''}`}
            onClick={openCreate}
            style={{ height: isGeneric ? '1.5rem' : undefined, minHeight: isGeneric ? '1.5rem' : undefined, padding: isGeneric ? '0 0.875rem' : '0.5rem 1rem', fontSize: '0.875rem', display: 'flex', alignItems: 'center', gap: '0.375rem' }}
          >
            <Plus size={15} /> Create Pipeline
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="generic-pipelines-scroll-region">
      {loading ? (
        <div style={{ textAlign: 'center', padding: '3rem', color: 'var(--text-secondary)' }}>Loading pipelines...</div>
      ) : pipelines.length === 0 ? (
        <div className="card" style={{ padding: '3rem', textAlign: 'center' }}>
          <GitBranch size={48} style={{ color: 'var(--text-secondary)', opacity: 0.3, marginBottom: '1rem' }} />
          <h3 style={{ color: 'var(--text-secondary)', marginBottom: '0.5rem' }}>No pipelines yet</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginBottom: '1rem' }}>
            Create your first sales pipeline to organize deals by workflow.
          </p>
          <button className="btn-primary" onClick={openCreate} style={{ padding: '0.5rem 1.25rem' }}>
            <Plus size={15} style={{ marginRight: '0.375rem', verticalAlign: 'middle' }} /> Create Pipeline
          </button>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '1.25rem' }}>
          {pipelines.map((p) => (
            <div key={p.id} className={isGeneric ? 'card generic-pipeline-card' : 'card'} style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', minWidth: 0 }}>
                  <GitBranch size={20} style={{ color: 'var(--accent-color)', flexShrink: 0 }} />
                  <h3 style={{ fontSize: '1.05rem', fontWeight: '600', margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {p.name}
                  </h3>
                </div>
                {p.isDefault && (
                  <span style={{
                    padding: '0.2rem 0.5rem',
                    borderRadius: '4px',
                    fontSize: '0.7rem',
                    fontWeight: '600',
                    background: 'rgba(16, 185, 129, 0.1)',
                    color: '#10b981',
                    border: '1px solid rgba(16, 185, 129, 0.3)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25rem',
                    flexShrink: 0,
                  }}>
                    <Star size={11} fill="#10b981" /> Default
                  </span>
                )}
              </div>

              {isGeneric && <div aria-label={`${p.name} stages`} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.2rem 0.35rem', overflow: 'hidden', padding: '0.15rem 0', whiteSpace: 'normal', lineHeight: 1.35, color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                {(pipelineStages[p.id] || []).map((stage, index) => <span key={stage.id || `${stage.name}-${index}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}><span style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{stage.name}</span>{index < (pipelineStages[p.id] || []).length - 1 && <span aria-hidden="true" style={{ color: 'var(--accent-color)', fontWeight: 700 }}>→</span>}</span>)}
              </div>}

              <p style={{
                fontSize: '0.85rem',
                color: 'var(--text-secondary)',
                margin: 0,
                minHeight: '2.4em',
                lineHeight: 1.4,
              }}>
                {p.description || <span style={{ opacity: 0.5 }}>No description</span>}
              </p>

              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem' }}>
                <span style={{
                  padding: '0.25rem 0.625rem',
                  background: 'var(--subtle-bg)',
                  borderRadius: '999px',
                  fontWeight: '500',
                }}>
                  {p.dealCount || 0} {p.dealCount === 1 ? 'deal' : 'deals'}
                </span>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', borderTop: '1px solid var(--border-color)', paddingTop: '0.875rem' }}>
                <button
                  onClick={() => openEdit(p)}
                  title="Edit"
                  style={iconBtn}
                >
                  <Edit size={13} /> Edit
                </button>
                {p.isDefault && !isGeneric && (
                  <button
                    onClick={() => handleRemoveDefault(p.id)}
                    title="Remove default"
                    style={{ ...iconBtn, color: '#64748b' }}
                  >
                    Remove Default
                  </button>
                )}
                {!p.isDefault && !isGeneric && (
                  <button
                    onClick={() => handleSetDefault(p.id)}
                    title="Set as default"
                    style={{ ...iconBtn, color: '#10b981', borderColor: 'rgba(16, 185, 129, 0.3)', background: 'rgba(16, 185, 129, 0.08)' }}
                  >
                    <Check size={13} /> Set Default
                  </button>
                )}
                {!p.isDefault && (
                  <button
                    onClick={() => handleDelete(p)}
                    title="Delete"
                    style={{ ...iconBtn, color: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.3)', background: 'rgba(239, 68, 68, 0.08)' }}
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {!isGeneric && <PipelineStagesManager />}
      </div>

      {/* Modal */}
      {showModal && (
        <div
          onClick={closeModal}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            zIndex: 1000, backdropFilter: 'blur(4px)',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`card${isGeneric ? ' generic-pipeline-modal' : ''}`}
            style={{ width: '90%', maxWidth: '480px', maxHeight: '90vh', padding: '1.75rem', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', overflow: 'hidden', background: 'var(--modal-bg, #fff)', opacity: 1, backdropFilter: 'none', WebkitBackdropFilter: 'none' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem' }}>
                <GitBranch size={20} style={{ color: 'var(--accent-color)' }} />
                <h3 style={{ fontSize: '1.15rem', fontWeight: '600', margin: 0 }}>
                  {editing ? 'Edit Pipeline' : 'Create Pipeline'}
                </h3>
              </div>
              <button onClick={closeModal} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minHeight: 0, overflowY: 'auto' }}>
              <div>
                <label style={labelStyle}>Pipeline Name {isGeneric ? <span style={{ color: '#dc2626' }}>*</span> : '*'}</label>
                <input
                  className="input-field"
                  style={inputStyle}
                  type="text"
                  placeholder="e.g. Enterprise Sales"
                  value={form.name}
                  maxLength={isGeneric ? 30 : undefined}
                  onChange={(e) => {
                    const name = e.target.value;
                    setForm({ ...form, name: isGeneric ? name.slice(0, 30) : name });
                    if (isGeneric) setNameError(name.length > 30 ? 'Pipeline name cannot exceed 30 characters.' : '');
                  }}
                  onKeyDown={(e) => {
                    if (!isGeneric || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
                    const input = e.currentTarget;
                    if (input.value.length - (input.selectionEnd - input.selectionStart) >= 30) {
                      e.preventDefault();
                      setNameError('Pipeline name cannot exceed 30 characters.');
                    }
                  }}
                  onPaste={(e) => {
                    if (!isGeneric) return;
                    const input = e.currentTarget;
                    const text = e.clipboardData.getData('text');
                    const remaining = 30 - (input.value.length - (input.selectionEnd - input.selectionStart));
                    if (text.length > remaining) {
                      e.preventDefault();
                      const name = input.value.slice(0, input.selectionStart) + text.slice(0, Math.max(0, remaining)) + input.value.slice(input.selectionEnd);
                      setForm({ ...form, name });
                      setNameError('Pipeline name cannot exceed 30 characters.');
                    }
                  }}
                  onBlur={(e) => {
                    if (!isGeneric) return;
                    if (e.target.value.length === 30 && nameError === 'Pipeline name cannot exceed 30 characters.') return;
                    const value = e.target.value.trim();
                    setNameError(!value ? 'Pipeline name is required' : e.target.value.length > 30 ? 'Pipeline name cannot exceed 30 characters.' : !/^[A-Za-z ]+$/.test(value) ? 'Pipeline name can contain only letters and spaces.' : '');
                  }}
                  disabled={Boolean(editing?.isDefault && isGeneric)}
                  autoFocus
                />
                {isGeneric && nameError && <div role="alert" style={{ color: '#dc2626', fontSize: inputStyle.fontSize, marginTop: '0.375rem' }}>{nameError}</div>}
              </div>

              <div>
                <label style={labelStyle}>Description</label>
                <textarea
                  className="input-field"
                  style={{ ...inputStyle, minHeight: '80px', resize: 'vertical' }}
                  placeholder="Describe what this pipeline is for"
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                />
              </div>

              <div>
                <div className="pipelines-stage-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                  <label style={labelStyle}>Stages {isGeneric ? <span style={{ color: '#dc2626' }}>*</span> : '*'}</label>
                  <div className="pipelines-stage-controls" style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <div ref={existingStagePickerRef} style={{ position: 'relative' }}>
                      <button
                        type="button"
                        aria-label="Select Existing Stage"
                        aria-haspopup="listbox"
                        aria-expanded={existingStagePickerOpen}
                        title={stageSelectDisabled ? stageSelectHint : undefined}
                        disabled={stageSelectDisabled}
                        onClick={() => setExistingStagePickerOpen((open) => !open)}
                        style={{ ...iconBtn, minWidth: '180px', justifyContent: 'space-between', cursor: stageSelectDisabled ? 'not-allowed' : 'pointer' }}
                      >
                        <span>Select Existing Stage</span><ChevronDown size={14} />
                      </button>
                      {existingStagePickerOpen && createPortal(
                        <div role="listbox" aria-label="Existing stage options" onMouseDown={(event) => event.stopPropagation()} style={{ position: 'fixed', top: existingStagePickerRef.current ? existingStagePickerRef.current.getBoundingClientRect().bottom + 4 : 0, left: existingStagePickerRef.current ? existingStagePickerRef.current.getBoundingClientRect().left : 0, zIndex: 1200, width: 255, height: 200, maxHeight: 200, overflow: 'hidden', padding: 6, border: '1px solid var(--border-color)', borderRadius: 7, background: 'var(--modal-bg, #ffffff)', opacity: 1, backdropFilter: 'none', WebkitBackdropFilter: 'none', boxShadow: '0 12px 28px rgba(15, 23, 42, 0.18)', display: 'flex', flexDirection: 'column' }}>
                          {isGeneric && <input
                            autoFocus
                            aria-label="Search existing stages"
                            placeholder="Search stages"
                            value={existingStageSearch}
                            onChange={(event) => setExistingStageSearch(event.target.value)}
                            onClick={(event) => event.stopPropagation()}
                            style={{ ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 6, flexShrink: 0 }}
                          />}
                          <div data-stage-options style={{ minHeight: 0, flex: 1, overflowY: 'auto' }}>
                            {filteredExistingStages.length > 0 ? filteredExistingStages.map((stage) => (
                              <button
                                type="button"
                                role="option"
                                key={stage.id}
                                onClick={() => { addExistingStage({ target: { value: String(stage.id) } }); setExistingStagePickerOpen(false); setExistingStageSearch(''); }}
                                style={{ display: 'block', width: '100%', padding: '0.5rem 0.625rem', border: 0, borderRadius: 5, background: 'var(--modal-bg, #ffffff)', color: 'var(--text-primary)', textAlign: 'left', cursor: 'pointer' }}
                              >{stage.name}</button>
                            )) : <div style={{ padding: '0.5rem 0.625rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>No stages found</div>}
                          </div>
                        </div>,
                        document.body,
                      )}
                    </div>
                    <button type="button" onClick={addStage} style={iconBtn}><Plus size={13} /> Add Stage</button>
                  </div>
                </div>
                <div style={{ maxHeight: 'min(35vh, 300px)', overflowY: 'auto', paddingRight: '0.25rem' }}>
                  {editing && loadingStages ? (
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Loading pipeline stages...</div>
                  ) : stages.map((stage, index) => {
                    const required = isGeneric && Boolean(editing?.isDefault) && isRequiredStage(stage);
                    const isEditingStage = !required && (!editing || !stage.id || editingStageId === stage.id);
                    return (
                      <div key={stage.id || index} style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem', alignItems: 'center' }}>
                        {isEditingStage ? (
                          <input
                            className="input-field"
                            style={{ ...inputStyle, flex: 1 }}
                            placeholder="Stage name"
                            value={stage.name}
                            autoFocus={editing && editingStageId === stage.id}
                            onChange={(e) => setStages((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: e.target.value } : item))}
                            onBlur={(e) => stage.id && updateStage(stage, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                          />
                        ) : (
                          <span style={{ ...inputStyle, flex: 1, display: 'block', background: 'var(--surface-color)' }}>{stage.name}</span>
                        )}
                        {editing && stage.id && !required && !isEditingStage && (
                          <button type="button" onClick={() => setEditingStageId(stage.id)} style={iconBtn}>Edit</button>
                        )}
                        <span style={{ display: 'inline-flex', gap: '0.25rem', alignItems: 'center' }}>
                          <button type="button" onClick={() => moveStage(index, -1)} disabled={index === 0} style={isGeneric && index === 0 ? { ...iconBtn, opacity: 0.4, cursor: 'not-allowed' } : iconBtn} aria-label={`Move ${stage.name} up`} title="Move stage up"><ArrowUp size={13} /></button>
                          <button type="button" onClick={() => moveStage(index, 1)} disabled={index === stages.length - 1} style={isGeneric && index === stages.length - 1 ? { ...iconBtn, opacity: 0.4, cursor: 'not-allowed' } : iconBtn} aria-label={`Move ${stage.name} down`} title="Move stage down"><ArrowDown size={13} /></button>
                          {required ? <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>Required</span> : <button type="button" onClick={() => removeStage(stage, index)} style={{ ...iconBtn, color: '#ef4444' }} aria-label="Remove stage"><X size={13} /></button>}
                        </span>
                      </div>
                    );
                  })}
                  {!loadingStages && stages.length === 0 && <div style={{ fontSize: isGeneric ? inputStyle.fontSize : '0.8rem', color: 'var(--text-secondary)' }}>Add at least one stage.</div>}
                </div>
              </div>

              {error && (
                <div style={{
                  padding: '0.625rem 0.875rem',
                  borderRadius: '6px',
                  background: 'rgba(239, 68, 68, 0.1)',
                  color: '#ef4444',
                  fontSize: '0.85rem',
                  border: '1px solid rgba(239, 68, 68, 0.3)',
                }}>
                  {error}
                </div>
              )}

            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.625rem', marginTop: '1rem', flexShrink: 0 }}>
                <button
                  onClick={closeModal}
                  style={{
                    padding: '0.5rem 1rem',
                    borderRadius: '6px',
                    border: '1px solid var(--border-color)',
                    background: 'transparent',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontSize: '0.875rem',
                  }}
                >
                  Cancel
                </button>
                <button
                  className="btn-primary"
                  onClick={handleSave}
                  disabled={saving}
                  style={{ padding: '0.5rem 1.25rem', fontSize: '0.875rem', opacity: saving ? 0.7 : 1 }}
                >
                  {saving ? 'Saving...' : (editing ? 'Save Changes' : 'Create Pipeline')}
                </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const iconBtn = {
  padding: '0.4rem 0.625rem',
  borderRadius: '6px',
  border: '1px solid var(--border-color)',
  background: 'transparent',
  color: 'var(--text-primary)',
  cursor: 'pointer',
  fontSize: '0.8rem',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.3rem',
};

const labelStyle = {
  display: 'block',
  fontSize: '0.8rem',
  fontWeight: '500',
  marginBottom: '0.375rem',
  color: 'var(--text-secondary)',
};

const inputStyle = {
  width: '100%',
  padding: '0.5rem 0.75rem',
  fontSize: '0.875rem',
};

export default Pipelines;
