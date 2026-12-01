export const labelStyle = {
  display: 'block',
  fontSize: '0.75rem',
  color: 'var(--text-secondary)',
  marginBottom: '0.3rem',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
};

// Fields on every patient-detail form (Prescribe, Consent, Plans, Photos,
// Inventory) share this style.
//
// It used to be a 5%-white fill with an 8%-white border. That reads on the
// near-black dark ground but is invisible on the cream light one — white on
// cream, with no discernible border, so the inputs had no visible boundary at
// all in light mode. `--input-bg` and `--border-color` are both defined per
// theme, so the field now has an edge in either.
export const inputStyle = {
  width: '100%',
  padding: '0.55rem 0.75rem',
  background: 'var(--input-bg)',
  border: '1px solid var(--border-color)',
  borderRadius: 8,
  color: 'var(--text-primary)',
  fontSize: '0.9rem',
  outline: 'none',
};

export const th = {
  textAlign: 'left',
  padding: '0.5rem 0.6rem',
  color: 'var(--text-secondary)',
  fontWeight: 500,
  fontSize: '0.78rem',
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
};

export const td = {
  padding: '0.5rem 0.6rem',
  verticalAlign: 'top',
};

export function computeAgeFromDob(dob) {
  if (!dob) return '';
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age >= 0 ? String(age) : '';
}

export function sexLabel(g) {
  if (!g) return '';
  if (g === 'M') return 'Male';
  if (g === 'F') return 'Female';
  return g;
}

function importedRxField(record, ...aliases) {
  if (!record || typeof record !== 'object') return '';
  const wanted = new Set(aliases.map((key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '')));
  for (const [key, value] of Object.entries(record)) {
    const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!wanted.has(normalized) || value == null) continue;
    if (Array.isArray(value)) return value.map((part) => String(part ?? '').trim()).filter(Boolean).join(', ');
    if (typeof value === 'object') continue;
    const text = String(value).trim();
      if (text && !/^(?:[-–—]+|n\/?a|null|undefined)$/i.test(text)) return text;
  }
  return '';
}

function importedRxArray(record, ...aliases) {
  if (!record || typeof record !== 'object') return [];
  const wanted = new Set(aliases.map((key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '')));
  for (const [key, value] of Object.entries(record)) {
    const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!wanted.has(normalized) || value == null) continue;
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string' || !value.trim()) continue;
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch { /* malformed source item list: keep the rest of the prescription readable */ }
  }
  return [];
}

function importedRxUnit(value, unit) {
  const text = String(value || '').trim();
  const suffix = String(unit || '').trim();
  if (!text) return suffix;
  if (!suffix || text.toLowerCase().includes(suffix.toLowerCase())) return text;
  return `${text} ${suffix}`;
}

export function parseRxInstructions(raw) {
  const out = { zyluId: '', chiefComplaint: '', diagnosis: '', investigations: '', advice: '', status: '', notes: '' };
  if (!raw || typeof raw !== 'string') return out;
  try {
    const payload = JSON.parse(raw);
    const payloadItems = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? importedRxArray(payload, 'items', 'medicines', 'medications')
      : [];
    if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
        ((payload.source && typeof payload.source === 'object' && !Array.isArray(payload.source)) || payloadItems.length > 0)) {
      const source = payload.source && typeof payload.source === 'object' && !Array.isArray(payload.source)
        ? payload.source : payload;
      const items = payloadItems.length ? payloadItems : importedRxArray(source, 'items', 'medicines', 'medications');
      const importedDrugs = items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const name = importedRxField(item, 'Drug Name', 'Medicine Name', 'Medication Name', 'Name', 'Drug');
        if (!name) return null;
        return {
          name,
          strengthValue: importedRxField(item, 'Strength', 'Strength Value'),
          strengthUnit: importedRxField(item, 'Strength Unit'),
          dosage: importedRxUnit(importedRxField(item, 'Dosage'), importedRxField(item, 'Dosage Unit')),
          frequency: importedRxField(item, 'Frequency', 'Dose Frequency'),
          duration: importedRxField(item, 'Duration', 'Duration Days', 'Number of Days'),
          qty: importedRxField(item, 'Quantity', 'Qty'),
          preparation: importedRxUnit(
            importedRxField(item, 'Preparation', 'Dosage Form', 'Form'),
            importedRxField(item, 'Preparation Unit', 'Dosage Form Unit'),
          ),
          route: importedRxField(item, 'Route', 'Administration Route'),
          direction: importedRxField(item, 'Direction', 'Directions'),
          notes: importedRxField(item, 'Notes', 'Instruction', 'Instructions'),
        };
      }).filter(Boolean);
      const medicationNotes = importedDrugs
        .filter((drug) => drug.notes)
        .map((drug) => `${drug.name}: ${drug.notes}`)
        .join('\n');
      const sourceNotes = importedRxField(source, 'Notes', 'Instructions');
      return {
        ...out,
        isImported: true,
        zyluId: importedRxField(source, 'Prescription ID', 'Zylu Prescription ID'),
        prescriptionNumber: importedRxField(source, 'Prescription Number', 'Rx Number'),
        prescriptionDate: importedRxField(source, 'Prescription Date', 'Date'),
        chiefComplaint: importedRxField(source, 'Chief Complaint', 'Complaint'),
        diagnosis: importedRxField(source, 'Diagnosis'),
        investigations: importedRxField(source, 'Investigations', 'Investigation'),
        advice: importedRxField(source, 'Advice', 'Advice/Referrals', 'Advice Referrals'),
        status: importedRxField(source, 'Status'),
        notes: [sourceNotes, medicationNotes].filter(Boolean).join('\n'),
        sourceDoctorName: importedRxField(source, 'Doctor Name', 'Prescriber Name'),
        importedDrugs,
      };
    }
  } catch { /* ordinary free text */ }
  const lines = raw.split(/\r?\n/);
  const leftover = [];
  let bucket = null;
  for (const line of lines) {
    const z = line.match(/^\s*\[ZYLU-#?(\d+)\]\s*$/i);
    if (z) { out.zyluId = z[1]; bucket = null; continue; }
    const m = line.match(/^\s*(chief complaint|diagnosis|investigations?|advice|advice\/referrals?|status|notes?)\s*:\s*(.*)$/i);
    if (m) {
      const key = m[1].toLowerCase();
      const val = m[2].trim();
      if (key.startsWith('chief')) { out.chiefComplaint = val; bucket = 'chiefComplaint'; }
      else if (key.startsWith('diagnosis')) { out.diagnosis = val; bucket = 'diagnosis'; }
      else if (key.startsWith('invest')) { out.investigations = val; bucket = 'investigations'; }
      else if (key.startsWith('advice')) { out.advice = val; bucket = 'advice'; }
      else if (key.startsWith('status')) { out.status = val; bucket = null; }
      else if (key.startsWith('note')) { out.notes = val; bucket = 'notes'; }
      continue;
    }
    if (bucket && line.trim()) {
      out[bucket] = (out[bucket] ? out[bucket] + '\n' : '') + line.trim();
    } else if (line.trim()) {
      leftover.push(line.trim());
    }
  }
  if (!out.notes && leftover.length) out.notes = leftover.join('\n');
  return out;
}
