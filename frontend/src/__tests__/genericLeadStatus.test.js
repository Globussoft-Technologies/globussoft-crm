import { describe, expect, it } from 'vitest';
import { DEFAULT_LEAD_STATUS_STAGES, normalizeLeadStatusStages } from '../hooks/useGenericLeadStatuses';
import {
  GENERIC_LEAD_STATUS_EDIT_OPTIONS,
  genericLeadStatusLabel,
  genericLeadStatusValue,
  findGenericLeadStatusOption,
} from '../utils/genericLeadStatus';

describe('genericLeadStatus', () => {
  it.each(['not required', 'NOT REQUIRED', 'Not Required'])('matches %s to its configured status without changing its saved value', (status) => {
    const option = { value: 'Not required', label: 'Not required' };
    expect(findGenericLeadStatusOption(status, [option])).toBe(option);
  });

  it('matches configured names and stored keys while keeping unknown statuses separate', () => {
    const options = [{ value: 'custom-12', label: 'Not required' }];
    expect(findGenericLeadStatusOption('NOT REQUIRED', options)).toBe(options[0]);
    expect(findGenericLeadStatusOption('CUSTOM-12', options)).toBe(options[0]);
    expect(findGenericLeadStatusOption('Removed status', options)).toBeNull();
    expect(findGenericLeadStatusOption('prospect', GENERIC_LEAD_STATUS_EDIT_OPTIONS)?.value).toBe('Contacted');
    const customJunk = { value: 'custom-junk', label: 'Junk' };
    expect(findGenericLeadStatusOption('junk', [...GENERIC_LEAD_STATUS_EDIT_OPTIONS, customJunk])).toBe(customJunk);
  });

  it('uses the new pairing when a tenant has no saved status configuration', () => {
    const stages = normalizeLeadStatusStages(null);
    expect(stages).toEqual(DEFAULT_LEAD_STATUS_STAGES);
    expect(stages.map((stage) => stage.options.map((option) => option.label))).toEqual([
      ['New'], ['Contacted'], ['Interested'], ['Qualified', 'Unqualified'], ['Lost'], ['Won', 'Churned'],
    ]);
    expect(stages.flatMap((stage) => stage.options).map((option) => option.backend)).toEqual([
      'Lead', 'Contacted', 'Interested', 'Qualified', 'Unqualified', 'Lost', 'Won', 'Churned',
    ]);
  });

  it('shows the eight Generic CRM labels while preserving Lead as the New stored value', () => {
    expect(GENERIC_LEAD_STATUS_EDIT_OPTIONS).toEqual([
      { value: 'Lead', label: 'New' },
      { value: 'Contacted', label: 'Contacted' },
      { value: 'Interested', label: 'Interested' },
      { value: 'Unqualified', label: 'Unqualified' },
      { value: 'Qualified', label: 'Qualified' },
      { value: 'Lost', label: 'Lost' },
      { value: 'Won', label: 'Won' },
      { value: 'Churned', label: 'Churned' },
    ]);
    expect(genericLeadStatusLabel('Lead')).toBe('New');
    expect(genericLeadStatusValue('New')).toBe('Lead');
    expect(genericLeadStatusValue('Lead')).toBe('Lead');
  });

  it('normalizes legacy Generic CRM values for the editor without changing their labels elsewhere', () => {
    expect(genericLeadStatusValue('Prospect')).toBe('Contacted');
    expect(genericLeadStatusValue('Customer')).toBe('Won');
    expect(genericLeadStatusValue('Junk')).toBe('Unqualified');
  });
});
