import { describe, expect, it } from 'vitest';
import { parseRxInstructions } from '../../pages/wellness/patientDetail/shared/helpers';

describe('parseRxInstructions imported prescription payloads', () => {
  it('extracts readable clinical and medicine fields without showing source JSON', () => {
    const parsed = parseRxInstructions(JSON.stringify({
      source: {
        'Prescription Number': '3',
        'Prescription Date': '2025-11-14 11:29',
        'Doctor Name': 'DOCTOR MANSI',
        'Chief Complaint': 'Under eye pigmentation',
        Diagnosis: 'Dark circle',
        Advice: 'Post laser peeling',
        Notes: 'Use the roll-on at night.',
      },
      items: [{
        'Drug Name': 'C-Vit Serum',
        Frequency: 'Once a Day',
        Preparation: '-',
        Route: 'Topical',
      }],
    }));

    expect(parsed.prescriptionNumber).toBe('3');
    expect(parsed.prescriptionDate).toBe('2025-11-14 11:29');
    expect(parsed.sourceDoctorName).toBe('DOCTOR MANSI');
    expect(parsed.diagnosis).toBe('Dark circle');
    expect(parsed.advice).toBe('Post laser peeling');
    expect(parsed.notes).toBe('Use the roll-on at night.');
    expect(parsed.importedDrugs).toHaveLength(1);
    expect(parsed.importedDrugs[0]).toMatchObject({
      name: 'C-Vit Serum',
      frequency: 'Once a Day',
      route: 'Topical',
    });
    expect(parsed.importedDrugs[0].preparation).toBe('');
  });
});
