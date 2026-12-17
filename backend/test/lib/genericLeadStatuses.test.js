import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { DEFAULT_LEAD_STATUS_STAGES, validateLeadStatusStages } = require('../../lib/genericLeadStatuses');

describe('generic lead status configuration', () => {
  it('keeps Interested and Lost standalone and pairs Qualified with Unqualified', () => {
    expect(DEFAULT_LEAD_STATUS_STAGES.map((stage) => stage.options.map((option) => option.label))).toEqual([
      ['New'], ['Contacted'], ['Interested'], ['Qualified', 'Unqualified'], ['Lost'], ['Won', 'Churned'],
    ]);
    expect(DEFAULT_LEAD_STATUS_STAGES.flatMap((stage) => stage.options).filter((option) => option.negative)
      .map((option) => option.status)).toEqual(['Unqualified', 'Lost', 'Churned']);
  });

  it('accepts the defaults and a reordered, reduced set with a custom status', () => {
    expect(validateLeadStatusStages(JSON.stringify(DEFAULT_LEAD_STATUS_STAGES))).toBe(true);
    expect(validateLeadStatusStages(JSON.stringify([
      { id: 'follow-up', title: 'Follow up', options: [{ id: 'follow-up', label: 'Follow up', status: 'Follow up', negative: false }] },
      DEFAULT_LEAD_STATUS_STAGES[0],
    ]))).toBe(true);
  });

  it.each(['null', '{}', '[]', 'bad json', JSON.stringify(Array(21).fill(DEFAULT_LEAD_STATUS_STAGES[0]))])('rejects invalid shape or size: %s', (raw) => {
    expect(validateLeadStatusStages(raw)).toBe(false);
  });

  it.each(['id', 'label', 'status'])('rejects duplicate outcome %s', (field) => {
    const stages = structuredClone(DEFAULT_LEAD_STATUS_STAGES);
    stages[1].options[0][field] = stages[0].options[0][field];
    expect(validateLeadStatusStages(JSON.stringify(stages))).toBe(false);
  });

  it.each(['New', 'Prospect', 'Customer', 'Junk', 'junk', 'lead', 'win'])('allows user-chosen status names including %s', (status) => {
    const stages = [{ id: 'custom', title: status, options: [{ id: 'custom', label: status, status, negative: false }] }];
    expect(validateLeadStatusStages(JSON.stringify(stages))).toBe(true);
  });

  it.each(['', '<script>', 'a\nb', 'a'.repeat(81)])('rejects invalid stored values: %s', (status) => {
    const stages = structuredClone(DEFAULT_LEAD_STATUS_STAGES);
    stages[0].options[0].status = status;
    expect(validateLeadStatusStages(JSON.stringify(stages))).toBe(false);
  });
});
