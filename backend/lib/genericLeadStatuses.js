// Generic lead status configuration is separate from contact lifecycles.
const DEFAULT_LEAD_STATUS_STAGES = [
  { id: 'new', title: 'New', options: [{ id: 'new', label: 'New', status: 'Lead', negative: false }] },
  { id: 'contacted', title: 'Contacted', options: [{ id: 'contacted', label: 'Contacted', status: 'Contacted', negative: false }] },
  { id: 'interested', title: 'Interested', options: [{ id: 'interested', label: 'Interested', status: 'Interested', negative: false }] },
  { id: 'qualified-unqualified', title: 'Qualified / Unqualified', options: [{ id: 'qualified', label: 'Qualified', status: 'Qualified', negative: false }, { id: 'unqualified', label: 'Unqualified', status: 'Unqualified', negative: true }] },
  { id: 'lost', title: 'Lost', options: [{ id: 'lost', label: 'Lost', status: 'Lost', negative: true }] },
  { id: 'won-churned', title: 'Won / Churned', options: [{ id: 'won', label: 'Won', status: 'Won', negative: false }, { id: 'churned', label: 'Churned', status: 'Churned', negative: true }] },
];

function validateLeadStatusStages(raw) {
  let stages;
  try { stages = JSON.parse(String(raw)); } catch { return false; }
  if (!Array.isArray(stages) || stages.length < 1 || stages.length > 20) return false;
  const ids = new Set();
  const optionIds = new Set();
  const labels = new Set();
  const statuses = new Set();
  const validText = (value) => typeof value === 'string' && value === value.trim()
    && value.length > 0 && value.length <= 80 && !/[<>]/.test(value)
    && !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
  for (const stage of stages) {
    if (!validText(stage?.id) || ids.has(stage.id) || !validText(stage.title)
      || !Array.isArray(stage.options) || stage.options.length < 1 || stage.options.length > 5) return false;
    ids.add(stage.id);
    for (const option of stage.options) {
      if (!validText(option?.id) || optionIds.has(option.id) || !validText(option.label)
        || !validText(option.status) || typeof option.negative !== 'boolean'
        || labels.has(option.label.toLowerCase()) || statuses.has(option.status.toLowerCase())) return false;
      optionIds.add(option.id);
      labels.add(option.label.toLowerCase());
      statuses.add(option.status.toLowerCase());
    }
  }
  return true;
}

module.exports = { DEFAULT_LEAD_STATUS_STAGES, validateLeadStatusStages };
