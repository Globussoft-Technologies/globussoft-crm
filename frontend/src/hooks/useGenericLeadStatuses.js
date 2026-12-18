import { useContext, useEffect, useState } from 'react';
import { AuthContext } from '../appContexts';
import { fetchApi } from '../utils/api';
import { findGenericLeadStatusOption, genericLeadStatusLabel, genericLeadStatusValue } from '../utils/genericLeadStatus';

export const LEAD_STATUS_SETTING_KEY = 'generic.leadStatusStages';
export const LEAD_STATUSES_CHANGED = 'crm:lead-statuses-changed';
export const DEFAULT_LEAD_STATUS_STAGES = [
  { id: 'new', title: 'New', options: [{ id: 'new', label: 'New', backend: 'Lead', negative: false }] },
  { id: 'contacted', title: 'Contacted', options: [{ id: 'contacted', label: 'Contacted', backend: 'Contacted', negative: false }] },
  { id: 'interested', title: 'Interested', options: [{ id: 'interested', label: 'Interested', backend: 'Interested', negative: false }] },
  { id: 'qualified-unqualified', title: 'Qualified / Unqualified', options: [{ id: 'qualified', label: 'Qualified', backend: 'Qualified', negative: false }, { id: 'unqualified', label: 'Unqualified', backend: 'Unqualified', negative: true }] },
  { id: 'lost', title: 'Lost', options: [{ id: 'lost', label: 'Lost', backend: 'Lost', negative: true }] },
  { id: 'won-churned', title: 'Won / Churned', options: [{ id: 'won', label: 'Won', backend: 'Won', negative: false }, { id: 'churned', label: 'Churned', backend: 'Churned', negative: true }] },
];

export function normalizeLeadStatusStages(raw) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  // Older mock APIs and tenants without an override use the initial stages.
  if (parsed == null) return DEFAULT_LEAD_STATUS_STAGES;
  if (!Array.isArray(parsed) || !parsed.length || parsed.some((stage) => !stage?.id
    || !stage.title || !Array.isArray(stage.options) || !stage.options.length
    || stage.options.some((option) => !option?.id || !option.label || !(option.status || option.backend)))) {
    throw new Error('Invalid lead status configuration');
  }
  return parsed.map((stage) => ({ ...stage, options: stage.options.map((option) => ({
    ...option, backend: option.status || option.backend, negative: option.negative === true,
  })) }));
}

export function useGenericLeadStatuses(enabled) {
  const { tenant, user } = useContext(AuthContext) || {};
  const scope = `${tenant?.id || user?.tenantId || 'current'}:${user?.userId || user?.id || 'current'}`;
  const [state, setState] = useState({ scope, stages: DEFAULT_LEAD_STATUS_STAGES, ready: false, error: false });
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    let revision = 0;
    const refresh = () => {
      const requestRevision = ++revision;
      return fetchApi(`/api/tenant-settings/${LEAD_STATUS_SETTING_KEY}`, { silent: true })
      .then((setting) => {
        if (active && revision === requestRevision) setState({ scope, stages: normalizeLeadStatusStages(setting?.value), ready: true, error: false });
      })
      .catch(() => {
        if (active && revision === requestRevision) setState((current) => ({ scope, stages: current.scope === scope ? current.stages : DEFAULT_LEAD_STATUS_STAGES, ready: true, error: true }));
      });
    };
    const changed = (event) => {
      if (event.detail?.scope === scope) {
        revision += 1;
        setState({ scope, stages: event.detail.stages, ready: true, error: false });
      }
    };
    refresh();
    window.addEventListener(LEAD_STATUSES_CHANGED, changed);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener(LEAD_STATUSES_CHANGED, changed);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, scope]);
  const stages = state.scope === scope ? state.stages : DEFAULT_LEAD_STATUS_STAGES;
  const options = stages.flatMap((stage) => stage.options.map((option) => ({ value: option.backend, label: option.label })));
  const label = (status) => findGenericLeadStatusOption(status, options)?.label || genericLeadStatusLabel(status);
  const value = (status) => findGenericLeadStatusOption(status, options)?.value || genericLeadStatusValue(status);
  return { stages, options, label, value, scope, ready: state.scope === scope && state.ready, error: state.error };
}
