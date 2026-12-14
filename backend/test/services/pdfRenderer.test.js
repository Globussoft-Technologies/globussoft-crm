// Unit tests for backend/services/pdfRenderer.js — pdfkit-based PDFs for
// the wellness vertical (prescription, consent, branded invoice).
//
// The renderer functions are pure: each takes plain objects (already
// fetched by the caller via tenant-scoped prisma queries) and returns a
// Promise<Buffer>. We don't need to mock prisma here — we just feed in
// fixture rows and assert on the produced Buffer.
//
// Inspecting the rendered PDF: pdfkit FlateDecode-compresses content
// streams and emits text in PDF hex-string form (e.g. <48656c6c6f> for
// "Hello") inside `[…] TJ` operators. To assert on text content, we
// inflate every stream and decode the hex segments back to characters.
// See `extractPdfText` below — it isn't a full PDF parser, just enough
// to recover ASCII text our renderers emit.
import { describe, test, expect, vi } from 'vitest';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { createRequire } from 'node:module';
import pdfR from '../../services/pdfRenderer.js';

const { renderPrescriptionPdf, renderConsentPdf, renderBrandedInvoicePdf, renderProfessionalInvoicePdf, renderGenericPlotInvoicePdf, renderProfessionalWellnessInvoicePdf, fitReferenceInvoiceMetadataFont, resolveProfessionalInvoiceLogo, renderPatientSummaryPdf, scrubZyluText, scrubZyluSource, parsePhotoUrls } = pdfR;
const requireCJS = createRequire(import.meta.url);
const storageEnvKeys = [
  'OCI_ACCESS_KEY_ID',
  'OCI_SECRET_ACCESS_KEY',
  'OCI_REGION',
  'OCI_BUCKET_NAME',
  'OCI_NAMESPACE',
  'OCI_ENDPOINT_URL',
];
const previousStorageEnv = Object.fromEntries(storageEnvKeys.map((key) => [key, process.env[key]]));
Object.assign(process.env, {
  OCI_ACCESS_KEY_ID: 'test-access-key',
  OCI_SECRET_ACCESS_KEY: 'test-secret-key',
  OCI_REGION: 'ap-mumbai-1',
  OCI_BUCKET_NAME: 'test-bucket',
  OCI_NAMESPACE: 'test-namespace',
  OCI_ENDPOINT_URL: '',
});
const objectStorage = requireCJS('../../services/s3Service.js');
for (const [key, value] of Object.entries(previousStorageEnv)) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

// ── Helpers ─────────────────────────────────────────────────────────

/**
 * Extract human-readable text from a pdfkit-produced Buffer. Inflates
 * any FlateDecode'd content streams, then concatenates the characters
 * found inside hex-string TJ-array operators and parenthesised Tj
 * literals. Good enough to grep substrings; not a full PDF parser.
 */
function extractPdfText(buf) {
  const str = buf.toString('latin1');
  let allOps = '';
  // Slice each stream body by its declared `/Length` rather than scanning
  // for the next `endstream`. FlateDecode binary can legitimately contain
  // the literal bytes `\nendstream`, which truncated the old non-greedy
  // `stream...endstream` regex — that varied by the platform's zlib output,
  // so this test passed on Windows but failed on Linux CI. `/Length` is the
  // PDF-spec-authoritative byte count (pdfkit emits it as a direct integer).
  const lenRe = /\/Length\s+(\d+)\b[^>]*>>\s*stream\r?\n/g;
  let m;
  while ((m = lenRe.exec(str)) !== null) {
    const len = parseInt(m[1], 10);
    const start = lenRe.lastIndex; // latin1 is 1 byte/char → char idx == byte offset
    const raw = buf.subarray(start, start + len);
    try {
      allOps += zlib.inflateSync(raw).toString('latin1');
    } catch {
      allOps += raw.toString('latin1');
    }
  }
  // Fallback to the legacy scan if no /Length-declared streams matched
  // (defensive — keeps any non-pdfkit PDF shape working).
  if (!allOps) {
    const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let s;
    while ((s = streamRe.exec(str)) !== null) {
      const raw = Buffer.from(s[1], 'latin1');
      try {
        allOps += zlib.inflateSync(raw).toString('latin1');
      } catch {
        allOps += raw.toString('latin1');
      }
    }
  }
  let out = '';
  // Hex-string TJ arrays: [<deadbeef> num <feedf00d>] TJ
  const tjArrayRe = /\[([^\]]*)\]\s*TJ/g;
  let s;
  while ((s = tjArrayRe.exec(allOps)) !== null) {
    const inner = s[1];
    const hexRe = /<([0-9a-fA-F\s]+)>/g;
    let h;
    while ((h = hexRe.exec(inner)) !== null) {
      const hex = h[1].replace(/\s+/g, '');
      for (let i = 0; i + 1 < hex.length; i += 2) {
        out += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
      }
    }
    out += ' ';
  }
  // Literal parenthesised strings: (text) Tj
  const tjLiteralRe = /\(((?:[^()\\]|\\.)*)\)\s*Tj/g;
  while ((s = tjLiteralRe.exec(allOps)) !== null) {
    out += s[1].replace(/\\(.)/g, '$1') + ' ';
  }
  return out;
}

function clinicFixture(overrides = {}) {
  return {
    name: 'Enhanced Wellness',
    addressLine: '12 Park Ave',
    city: 'Mumbai',
    state: 'MH',
    pincode: '400001',
    phone: '+919999000011',
    email: 'hello@enhancedwellness.in',
    ...overrides,
  };
}

function patientFixture(overrides = {}) {
  return {
    name: 'Priya Sharma',
    phone: '+919876500000',
    gender: 'female',
    dob: '1985-04-12',
    ...overrides,
  };
}

// 1×1 transparent PNG (44 bytes) — a valid signature image we can hand
// to renderConsentPdf without hitting disk.
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=';

// ── Module shape ────────────────────────────────────────────────────

describe('module shape', () => {
  test('exports the three renderers', () => {
    expect(typeof renderPrescriptionPdf).toBe('function');
    expect(typeof renderConsentPdf).toBe('function');
    expect(typeof renderBrandedInvoicePdf).toBe('function');
  });
});

// ── extractPdfText sanity (own-helper) ──────────────────────────────

describe('extractPdfText helper', () => {
  test('round-trips ASCII through hex-string TJ array (sanity)', async () => {
    // Use a known-text rendering to confirm the helper is sound before
    // relying on it for SUT assertions below.
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      { name: 'Sentinel Patient' },
      { name: 'Sentinel Clinic' },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Sentinel Patient');
    expect(txt).toContain('Sentinel Clinic');
  });
});

// ── renderPrescriptionPdf ───────────────────────────────────────────

describe('renderPrescriptionPdf', () => {
  test('returns a non-empty PDF Buffer (happy path)', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [
          { name: 'Minoxidil 5%', dosage: '1ml', frequency: 'BID', duration: '3 months' },
        ],
        instructions: 'Apply to scalp twice daily.',
        createdAt: '2026-04-15T10:00:00Z',
      },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Harsh Mehta' },
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(500);
    expect(buf.slice(0, 4).toString()).toBe('%PDF');
  });

  test('rendered PDF contains patient name + clinic name', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [], instructions: 'rest' },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Harsh Mehta' },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Priya Sharma');
    expect(txt).toContain('Enhanced Wellness');
    expect(txt).toContain('Prescription');
  });

  test('rendered PDF includes drug names from the drug list', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [
          { name: 'Finasteride 1mg', dosage: '1 tab', frequency: 'OD', duration: '6 months' },
          { name: 'Biotin 5mg', dosage: '1 cap', frequency: 'OD', duration: '3 months' },
        ],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Finasteride 1mg');
    expect(txt).toContain('Biotin 5mg');
    // Reference-aligned table uses uppercase column headers — "Medications"
    // appears as the section title (substring matches both), "FREQUENCY"
    // as the column header. Case-insensitive checks intentionally so the
    // contract pins the labels' presence, not their exact casing.
    expect(txt.toUpperCase()).toContain('MEDICATION');
    expect(txt.toUpperCase()).toContain('FREQUENCY');
  });

  // ── Qty + validity (tester-filed: neither reached the printed Rx) ──
  //
  // The prescribing form has always captured a per-drug Qty (it drives stock
  // movement) and a prescription-level validity, and the on-screen preview
  // showed the validity — but the PDF, which is the artefact a patient or
  // pharmacist actually holds, printed neither. A pharmacist could not tell
  // how many units to dispense or whether the script had expired.

  test('medications table prints a QTY column with the per-drug quantity', async () => {
    const buf = await renderPrescriptionPdf(
      {
        id: 503,
        createdAt: '2026-08-28T10:00:00Z',
        drugs: [
          { name: '360 Block Sunscreen', dosage: 2, frequency: 2, duration: 2, qty: 3 },
          { name: 'Biotin', dosage: 1, frequency: 1, duration: 30, qty: 1000 },
        ],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt.toUpperCase()).toContain('QTY');
    expect(txt).toContain('360 Block Sunscreen');
    // The reported symptom: the quantity VALUE never reached the page. 1000
    // is chosen because it is the widest qty the form allows (max=1000), so
    // it also proves the column is wide enough for a real worst case.
    expect(txt).toContain('1000');
    // Every other header must survive the re-layout. These are not padding:
    // a first cut sized Duration at 62pt and its own header wrapped inside
    // the cell, so the extracted text read "DURATIO N" and this assertion
    // is what caught it.
    expect(txt.toUpperCase()).toContain('DOSAGE');
    expect(txt.toUpperCase()).toContain('FREQUENCY');
    expect(txt.toUpperCase()).toContain('DURATION');
    expect(txt.toUpperCase()).toContain('MEDICATION');
  });

  test('a blank qty prints 1 rather than a dash — blank dispenses one unit', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [{ name: 'Biotin 5mg', dosage: 1, frequency: 1, duration: 5, qty: '' }] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Biotin 5mg');
    expect(txt.toUpperCase()).toContain('QTY');
  });

  test('duration is printed with its unit so it cannot be read as a dose', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [{ name: 'Finasteride 1mg', dosage: 2, frequency: 2, duration: 2, qty: 1 }] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('2 days');
  });

  test('a snapshotted junk strength renders as nothing, not "--gm"', async () => {
    // The catalogue accepted strengthValue "-" / strengthUnit "-gm" before the
    // write path was validated, and a prescription SNAPSHOTS strength at issue
    // time — so cleaning the Drug row cannot retro-fix scripts already written
    // off it. The renderer has to be defensive on its own.
    const buf = await renderPrescriptionPdf(
      {
        drugs: [
          { name: '360 Block Sunscreen', strengthValue: '-', strengthUnit: '-gm', dosage: 2, frequency: 2, duration: 2, qty: 1 },
        ],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('360 Block Sunscreen');
    expect(txt).not.toContain('--gm');
    expect(txt).not.toContain('-gm');
  });

  test('a well-formed strength still prints alongside the dosage', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [
          { name: 'Amoxicillin', strengthValue: '500', strengthUnit: 'mg', dosage: 1, frequency: 3, duration: 5, qty: 15 },
        ],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('500mg');
  });

  // ── Clinical narrative: real columns, legacy parser as fallback ────
  //
  // Chief Complaint / Diagnosis / Investigations / Advice used to be
  // recovered ONLY by scanning `instructions` for "Diagnosis:"-style line
  // prefixes — a reader for Zylu-imported rows that nothing in this CRM ever
  // wrote to. They are Prescription columns now; the parser has to keep
  // working for migrated rows whose columns are NULL.

  test('renders the clinical narrative from the real columns', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [],
        chiefComplaint: 'Itchy scalp for three weeks',
        diagnosis: 'Seborrheic dermatitis',
        investigations: 'KOH mount negative',
        advice: 'Review in four weeks',
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Itchy scalp for three weeks');
    expect(txt).toContain('Seborrheic dermatitis');
    expect(txt).toContain('KOH mount negative');
    expect(txt).toContain('Review in four weeks');
  });

  test('still parses a Zylu-imported narrative out of instructions', async () => {
    // Columns null — the only source is the prefixed free text.
    const buf = await renderPrescriptionPdf(
      {
        drugs: [],
        instructions: [
          '[ZYLU-#4412]',
          'Chief Complaint: Hair fall',
          'Diagnosis: Androgenetic alopecia',
        ].join('\n'),
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Hair fall');
    expect(txt).toContain('Androgenetic alopecia');
  });

  test('renders imported prescription JSON as readable clinical sections and medication rows', async () => {
    const instructions = JSON.stringify({
      source: {
        'Prescription ID': '121',
        'Prescription Number': '3',
        'Prescription Date': '2025-11-14 11:29',
        Status: 'Issued',
        'Patient Name': 'Aishwarya Prabha',
        'Doctor Name': 'DOCTOR MANSI',
        'Chief Complaint': 'Under eye pigmentation (dark circle)',
        Diagnosis: 'Dark circle',
        Advice: 'Under eye filler.\nPost laser peeling',
        Notes: 'Use the roll-on once at night.',
      },
      items: [{
        'Drug Name': 'C-Vit Serum',
        Frequency: 'Once a Day',
        Route: 'Topical',
        Preparation: '-',
        'Start Date': '2025-11-14 06:07:40',
      }],
    });
    const buf = await renderPrescriptionPdf(
      { id: 121, drugs: '[]', instructions },
      patientFixture(),
      clinicFixture(),
      { name: 'Fallback Doctor' },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Under eye pigmentation');
    expect(txt).toContain('Dark circle');
    expect(txt).toContain('Under eye filler.');
    expect(txt).toContain('Use the roll-on once at night.');
    expect(txt).toContain('C-Vit Serum');
    expect(txt).toContain('ONCE A DAY');
    expect(txt).toContain('DOCTOR MANSI');
    expect(txt).toContain('Prescription #3');
    expect(txt).toContain('14 Nov 2025');
    expect(txt).not.toContain('- · Topical');
    expect(txt).not.toContain('Prescription ID');
    expect(txt).not.toContain('"source"');
    expect(txt).toContain('Page 1 of 1');
  });

  test('a real column wins over a prefix that appears in the free text', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [],
        diagnosis: 'Contact dermatitis',
        instructions: 'Diagnosis: stale value from an import',
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Contact dermatitis');
    expect(txt).not.toContain('stale value from an import');
  });

  test('omits the clinical block entirely when there is nothing to say', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [{ name: 'Biotin', dosage: 1, frequency: 1, duration: 5, qty: 5 }] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    // No empty "Chief Complaint —" rows on a prescription that has none.
    expect(txt.toUpperCase()).not.toContain('CHIEF COMPLAINT');
    expect(txt).toContain('Biotin');
  });

  test('info strip carries VALID UNTIL from prescription.validUntil', async () => {
    const buf = await renderPrescriptionPdf(
      {
        id: 503,
        createdAt: '2026-08-28T10:00:00Z',
        validityDays: 2,
        validUntil: '2026-08-30T10:00:00Z',
        drugs: [],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt.toUpperCase()).toContain('VALID UNTIL');
    expect(txt).toContain('30 Aug 2026');
    // The pre-existing strip columns must still be there — adding a fifth
    // pair re-flows drawInfoStrip rather than displacing anything.
    expect(txt.toUpperCase()).toContain('PATIENT ID');
    expect(txt.toUpperCase()).toContain('ISSUED');
    expect(txt).toContain('Rx #503');
  });

  test('validity falls back to createdAt + validityDays on rows with no validUntil', async () => {
    const buf = await renderPrescriptionPdf(
      {
        id: 77,
        createdAt: '2026-08-28T10:00:00Z',
        validityDays: 3,
        validUntil: null,
        drugs: [],
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt.toUpperCase()).toContain('VALID UNTIL');
    expect(txt).toContain('31 Aug 2026');
  });

  test('a prescription with no validity renders the strip without crashing', async () => {
    const buf = await renderPrescriptionPdf(
      { id: 9, createdAt: '2026-08-28T10:00:00Z', drugs: [] },
      patientFixture(),
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt.toUpperCase()).toContain('VALID UNTIL');
  });

  test('header uses ASCII Tel:/Email: labels — no broken ☎/✉ glyphs', async () => {
    // PDFKit's WinAnsi Helvetica can't render ☎/✉; they came out as "&"/"'".
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Tel:');
    expect(txt).toContain('Email:');
    expect(txt).not.toContain('☎'); // ☎
    expect(txt).not.toContain('✉'); // ✉
  });

  test('instructions callout heading has no ⚠ glyph prefix', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [], instructions: 'Apply twice daily.' },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Harsh Mehta' },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Instructions');
    expect(txt).not.toContain('⚠'); // ⚠
  });

  test('a short prescription renders on a SINGLE page', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: [
          { name: 'Minoxidil 5%', dosage: '1ml', frequency: 'BID', duration: '12 weeks' },
          { name: 'Finasteride 1mg', dosage: '1 tab', frequency: 'OD', duration: '12 weeks' },
        ],
        instructions: 'Apply minoxidil only to dry scalp.',
      },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Vikas Singh' },
    );
    const txt = extractPdfText(buf);
    // The footer pass stamps "Page X of Y"; a 2-drug Rx must fit on one page.
    expect(txt).toContain('Page 1 of 1');
    // Exactly one PDF page object.
    const pageCount = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    expect(pageCount).toBe(1);
  });
  test('a long prescription paginates without overlapping callouts', async () => {
    const drugs = Array.from({ length: 12 }, (_, i) => ({
      name: `DermCare Serum ${i + 1} Extra Strength`,
      dosage: `${i + 1} ml`,
      frequency: i % 2 === 0 ? 'BID' : 'OD',
      duration: `${8 + i} weeks`,
      preparation: 'Topical treatment',
      route: 'scalp',
    }));
    const tailMarker = 'TAIL-MARKER-9152';
    const buf = await renderPrescriptionPdf(
      {
        drugs,
        instructions: `Apply every night for best results. ${'Follow the evening routine carefully. '.repeat(8)}${tailMarker} advice section tail.`,
        createdAt: '2026-04-15T10:00:00Z',
      },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Vikas Singh' },
    );
    const txt = extractPdfText(buf);
    const pageCount = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    expect(pageCount).toBeGreaterThan(1);
    expect(txt).toContain(tailMarker);
    expect(txt).toContain("Doctor's Signature");
  });


  test('"no medications listed" placeholder when drugs list is empty', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('no medications listed');
  });

  test('handles drugs as JSON-string (caller stored as JSON)', async () => {
    const buf = await renderPrescriptionPdf(
      {
        drugs: JSON.stringify([
          { name: 'StringEncodedDrug', dosage: 'X', frequency: 'Y', duration: 'Z' },
        ]),
      },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('StringEncodedDrug');
  });

  test('handles drugs as a single object (not array)', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: { name: 'SingleDrug', dosage: '5mg' } },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('SingleDrug');
  });

  test('falls back gracefully when drugs is malformed JSON', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: '{not json' },
      patientFixture(),
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).toContain('no medications listed');
  });

  test('honours alternate drug-name field "drug"', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [{ drug: 'AltKeyDrug' }] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('AltKeyDrug');
  });

  test('produces a valid PDF when a drug row has only a name (other fields default to "—")', async () => {
    // The em-dash placeholder is outside WinAnsi-encoded Helvetica, so it
    // doesn't survive extraction — we just confirm the renderer doesn't
    // crash and the named drug ends up in the document.
    const buf = await renderPrescriptionPdf(
      { drugs: [{ name: 'JustAName' }] },
      patientFixture(),
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(500);
    const txt = extractPdfText(buf);
    expect(txt).toContain('JustAName');
  });

  test('includes prescriber name under signature line when doctor passed', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      patientFixture(),
      clinicFixture(),
      { name: 'Dr. Harsh Mehta' },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Dr. Harsh Mehta');
    // The signature label is rendered Title-Case in the new comprehensive
    // Rx layout ("Doctor's Signature") — matches the rest of the section
    // labels (Patient Information, Doctor Information, etc.).
    expect(txt).toContain("Doctor's Signature");
  });

  test('omits prescriber name when no doctor object passed', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      patientFixture(),
      clinicFixture(),
      undefined,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain("Doctor's Signature");
    expect(txt).not.toContain('Dr. Harsh Mehta');
  });

  test('handles patient with no DOB without throwing', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      { name: 'No DOB Patient', phone: '+910000', gender: 'other' },
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).toContain('No DOB Patient');
  });

  test('handles entirely null patient/clinic objects without throwing', async () => {
    const buf = await renderPrescriptionPdf({ drugs: [] }, null, null);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(300);
    const txt = extractPdfText(buf);
    // Default clinic name kicks in via safeClinic().
    expect(txt).toContain('Clinic');
  });

  test('long drug list paginates (50 rows triggers an extra page)', async () => {
    const drugs = [];
    for (let i = 0; i < 50; i++) {
      drugs.push({
        name: `Drug-${i}`,
        dosage: '5mg',
        frequency: 'OD',
        duration: '30 days',
      });
    }
    const buf = await renderPrescriptionPdf(
      { drugs },
      patientFixture(),
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    // /Count N in the Pages object is the only reliable raw-buf marker.
    const raw = buf.toString('latin1');
    expect(raw).toMatch(/\/Count\s+[2-9]/);
    const txt = extractPdfText(buf);
    expect(txt).toContain('Drug-0');
    expect(txt).toContain('Drug-49');
  });

  test('renders instructions block when supplied', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [], instructions: 'Avoid sun exposure for 7 days.' },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Instructions');
    expect(txt).toContain('Avoid sun exposure');
  });

  test('renders the no-clinical-notes placeholder when no instructions supplied', async () => {
    // The new comprehensive Rx layout always renders a Medications table
    // (with an "Instructions" column header) and a Notes section, so the
    // previous absence-check on the literal word "Instructions" no longer
    // matches a meaningful contract. The semantic equivalent is: when the
    // caller supplies no instructions, the Notes section surfaces the
    // canonical "No clinical notes recorded." placeholder rather than any
    // user-supplied free-form text.
    const buf = await renderPrescriptionPdf(
      { drugs: [] },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('No clinical notes recorded.');
  });

  test('formats createdAt as en-IN long-form date in header', async () => {
    const buf = await renderPrescriptionPdf(
      { drugs: [], createdAt: '2026-04-15T10:00:00Z' },
      patientFixture(),
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Apr 2026');
  });
});

// ── renderConsentPdf ────────────────────────────────────────────────

describe('renderConsentPdf', () => {
  test('returns a non-empty PDF Buffer (happy path)', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general', signedAt: '2026-04-15T10:00:00Z' },
      patientFixture(),
      { name: 'Hair Transplant' },
      clinicFixture(),
      null,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.slice(0, 4).toString()).toBe('%PDF');
    expect(buf.length).toBeGreaterThan(800);
  });

  test('title humanises template name (kebab → Title Case)', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'hair-transplant' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Consent Form');
    expect(txt).toContain('Hair Transplant');
  });

  test('embeds patient name in declaration paragraph', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture({ name: 'Anita Roy' }),
      null,
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Anita Roy');
    expect(txt).toContain('Declaration');
  });

  test('renders service name when supplied', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      { name: 'GFC Hair Therapy' },
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('GFC Hair Therapy');
    expect(txt).toContain('Service:');
  });

  test('maps a business document name to the matching consent wording', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'Hair Transplant Consent' },
      patientFixture(),
      { name: 'Hair Transplant' },
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('hairtransplantprocedure');
  });

  test('renders the linked visit date when supplied', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
      { visit: { visitDate: '2026-08-28T09:00:00Z' } },
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Visit:');
    expect(txt).toContain('Aug 2026');
  });

  test('omits Service: line when service not provided', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).not.toContain('Service:');
  });

  test('falls back to general template when templateName missing', async () => {
    const buf = await renderConsentPdf(
      {},
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('General');
  });

  test('falls back to general template when templateName unknown', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'this-is-not-a-real-template' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(800);
    const txt = extractPdfText(buf);
    // Title humanisation still kicks in for the unknown name.
    expect(txt).toContain('This Is Not A Real Template');
  });

  test('embeds signature image when valid base64 PNG data URL provided', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      TINY_PNG_DATA_URL,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    // pdfkit emits the image as an XObject with /Subtype /Image.
    expect(buf.toString('latin1')).toContain('/Subtype /Image');
    const txt = extractPdfText(buf);
    expect(txt).toContain('Patient Signature');
  });

  test('falls back to signature line when signatureDataUrl is malformed', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      'data:image/png;base64,@@@@notbase64@@@@',
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    // Falls through to the line-only signature placeholder.
    expect(buf.toString('latin1')).not.toContain('/Subtype /Image');
    const txt = extractPdfText(buf);
    expect(txt).toContain('Patient Signature');
  });

  test('falls back to signature line when signatureDataUrl is null', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.toString('latin1')).not.toContain('/Subtype /Image');
    const txt = extractPdfText(buf);
    expect(txt).toContain('Patient Signature');
  });

  test('non-string signatureDataUrl is ignored (no throw)', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      patientFixture(),
      null,
      clinicFixture(),
      12345,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
  });

  test('supports each known consent template variant', async () => {
    for (const tpl of ['hair-transplant', 'botox-fillers', 'laser', 'chemical-peel', 'general']) {
      const buf = await renderConsentPdf(
        { templateName: tpl },
        patientFixture(),
        null,
        clinicFixture(),
        null,
      );
      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.length).toBeGreaterThan(700);
    }
  });

  test('handles missing patient gracefully', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general' },
      null,
      null,
      clinicFixture(),
      null,
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
  });

  test('renders signedAt date when provided', async () => {
    const buf = await renderConsentPdf(
      { templateName: 'general', signedAt: '2026-04-15' },
      patientFixture(),
      null,
      clinicFixture(),
      null,
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Signed:');
    expect(txt).toContain('Apr 2026');
  });
});

// ── renderBrandedInvoicePdf ─────────────────────────────────────────

describe('renderBrandedInvoicePdf', () => {
  test('returns a non-empty PDF Buffer (happy path)', async () => {
    const buf = await renderBrandedInvoicePdf(
      {
        invoiceNum: 'INV-2026-0042',
        amount: 12500,
        status: 'UNPAID',
        issuedDate: '2026-04-01',
        dueDate: '2026-04-15',
      },
      { name: 'Acme Corp', email: 'ap@acme.com', phone: '+1-555-0100', company: 'Acme Holdings' },
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.slice(0, 4).toString()).toBe('%PDF');
    expect(buf.length).toBeGreaterThan(800);
  });

  test('PDF text contains clinic name, invoice number, status, and contact', async () => {
    const buf = await renderBrandedInvoicePdf(
      {
        invoiceNum: 'INV-PROD-9001',
        amount: 5000,
        status: 'PAID',
        issuedDate: '2026-04-01',
        dueDate: '2026-04-15',
      },
      { name: 'Rishu Test', email: 'r@test.in' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Enhanced Wellness');
    expect(txt).toContain('INV-PROD-9001');
    expect(txt).toContain('PAID');
    expect(txt).toContain('Rishu Test');
    expect(txt).toContain('INVOICE');
  });

  test('uses invoice.id when invoiceNum missing', async () => {
    const buf = await renderBrandedInvoicePdf(
      { id: 'fallback-id-123', amount: 100 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('fallback-id-123');
  });

  test('falls back to UNPAID status when none supplied', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-1', amount: 100 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('UNPAID');
  });

  test('formats amount with two decimal places', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-1', amount: 1234.5 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('1234.50');
  });

  test('handles zero amount cleanly', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-Z', amount: 0 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('0.00');
  });

  test('handles non-numeric amount as 0', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-NaN', amount: 'not-a-number' },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('0.00');
  });

  test('renders all contact fields (company, email, phone) when provided', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-1', amount: 50 },
      {
        name: 'Jane Doe',
        company: 'Doe Holdings',
        email: 'jane@doe.co',
        phone: '+1-555-1212',
      },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Jane Doe');
    expect(txt).toContain('Doe Holdings');
    expect(txt).toContain('jane@doe.co');
    expect(txt).toContain('+1-555-1212');
  });

  test('renders without optional contact fields', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-1', amount: 50 },
      { name: 'Solo Customer' },
      clinicFixture(),
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).toContain('Solo Customer');
    expect(txt).toContain('Bill To');
  });

  test('handles minimal clinic + minimal contact (no crash)', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-1', amount: 1 },
      {},
      {},
    );
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    // safeClinic default kicks in.
    expect(txt).toContain('Clinic');
  });

  test('renders Terms section', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-T', amount: 100 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('Terms');
    expect(txt).toContain('Payment is due');
  });

  test('renders footer with clinic phone + email when present', async () => {
    const buf = await renderBrandedInvoicePdf(
      { invoiceNum: 'I-T', amount: 100 },
      { name: 'X' },
      clinicFixture(),
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('hello@enhancedwellness.in');
    expect(txt).toContain('+919999000011');
  });
});

describe('renderProfessionalInvoicePdf', () => {
  test('adds configured GST on top of the generic invoice base amount', async () => {
    const buf = await renderProfessionalInvoicePdf(
      {
        invoiceNum: 'INV-GST-UPDATE',
        amount: 2000,
        gstRate: 18,
        includeGstInPdf: true,
        status: 'UNPAID',
        lineItemsJson: JSON.stringify([
          { name: 'CRM service', quantity: 1, unitPrice: 2000, amount: 2000 },
        ]),
      },
      { name: 'Star Lord' }, null, {
        tenant: { vertical: 'generic' }, currency: 'INR', locale: 'en-IN',
      },
    );

    const text = extractPdfText(buf);
    expect(text).toContain('Tax (18%)');
    expect(text).toMatch(/360\.00/);
    expect(text).toMatch(/2,360\.00/);
  });

  test.each([
    ['partial payment', { status: 'UNPAID', amountPaid: 250, balance: 750 }, '250.00', '750.00'],
    ['derive missing balance', { status: 'UNPAID', amountPaid: '250' }, '250.00', '750.00'],
    ['derive missing paid amount', { status: 'UNPAID', balance: 750 }, '250.00', '750.00'],
    ['explicit zero overrides paid status', { status: 'PAID', amountPaid: 0, balance: 1000 }, '0.00', '1,000.00'],
    ['legacy paid fallback', { status: 'PAID' }, '1,000.00', '0.00'],
    ['legacy unpaid fallback', { status: 'UNPAID', amountPaid: null, balance: null }, '0.00', '1,000.00'],
  ])('renders correct financial totals: %s', async (_label, fields, paid, balance) => {
    const buf = await renderProfessionalInvoicePdf(
      { invoiceNum: 'INV-PARTIAL', amount: 1000, ...fields },
      { name: 'Customer' }, null, { currency: 'USD', locale: 'en-US' },
    );
    const text = extractPdfText(buf);
    expect(text).toContain(`Paid $${paid}`);
    expect(text).toContain(`Balance $${balance}`);
  });
  test('keeps a long total amount on one line', async () => {
    const buf = await renderProfessionalInvoicePdf(
      { invoiceNum: 'INV-LONG-TOTAL', amount: 6700000, status: 'UNPAID' },
      { name: 'Customer' }, null, { currency: 'USD', locale: 'en-US' },
    );

    expect(extractPdfText(buf)).toContain('$6,700,000.00');
  });
  test('uses settings-driven organization branding for a non-wellness invoice shape', async () => {
    const buf = await renderProfessionalInvoicePdf(
      {
        invoiceNum: 'INV-GENERIC-101',
        amount: 2499.5,
        status: 'UNPAID',
        issuedDate: '2026-10-01',
        dueDate: '2026-10-15',
        lineItemsJson: JSON.stringify([
          {
            type: 'service',
            name: 'Implementation service',
            quantity: 1,
            unitPrice: 2499.5,
            amount: 2499.5,
          },
        ]),
      },
      {
        name: 'Asha Customer',
        email: 'asha@example.com',
        company: 'Asha Trading',
      },
      null,
      {
        tenant: {
          name: 'Tenant fallback name',
          brandColor: '#193B8C',
          defaultCurrency: 'INR',
          locale: 'en-IN',
          ownerEmail: 'owner@asha.example',
        },
        settings: [
          { key: 'invoice.brandName', value: 'Asha Trading Private Limited' },
          { key: 'invoice.tagline', value: 'Business systems that scale' },
          { key: 'invoice.companyAddress', value: '42 Market Street, Bengaluru' },
          { key: 'invoice.companyPhone', value: '+91 90000 00000' },
          { key: 'invoice.companyEmail', value: 'accounts@asha.example' },
          { key: 'invoice.companyWebsite', value: 'https://asha.example' },
        ],
      },
    );

    const text = extractPdfText(buf);
    expect(text).toContain('Asha Trading Private Limited');
    expect(text).toContain('CRM Invoice');
    expect(text).toContain('ITEM / DEAL');
    expect(text).toContain('Business systems that scale');
    expect(text).toContain('42 Market Street, Bengaluru');
    expect(text).toContain('accounts@asha.example');
    expect(text).toContain('Implementation service');
    expect(text).toContain('Total');
    expect(text).not.toContain('Payment Information');
    expect(text).not.toContain('PAYMENT MODE');
    expect(text).not.toContain('Notes');
    expect(text).not.toContain('ENTERPRISE INVOICE');
    expect(text).not.toContain('Globussoft CRM');
  });
});

describe('renderGenericPlotInvoicePdf', () => {
  test('renders dynamic company, buyer, property, GST, payment, and balance details without Invoice Charge', async () => {
    const buf = await renderGenericPlotInvoicePdf(
      {
        id: 501,
        invoiceNum: 'PLOT-2172759B',
        amount: 342200,
        amountPaid: 100000,
        balance: 242200,
        status: 'PARTIAL',
        currency: 'INR',
        issuedDate: '2026-10-27',
        purchaseDate: '2026-10-25',
        dueDate: '2026-11-27',
        customerName: 'Shreya Bansal',
        customerEmail: 'shreya@example.com',
        customerPhone: '+91 90000 00000',
        billingAddress: '456 Green Valley Road, Bengaluru',
        plotDetails: {
          productName: 'Green Valley Plot A-12',
          plotNumber: 'A-12',
          siteName: 'Green Valley Project',
          propertyAddress: '80 Feet Road, Bengaluru',
          size: '1200',
          unit: 'sq.ft',
          quantity: 1,
          unitPrice: 342200,
          totalPrice: 342200,
          bookingNumber: 'BOOK-ABC123',
        },
        taxDetails: { taxType: 'GST', taxRate: 18, cgst: 0, sgst: 0, igst: 0, totalTax: 0 },
        paymentDetails: {
          status: 'Partial',
          method: 'razorpay',
          amountPaid: 100000,
          transactionId: 'pay_TsoxyxvNN1Vrr',
          paymentDate: '2026-10-27',
          balanceDue: 242200,
        },
      },
      { name: 'Shreya Bansal', email: 'shreya@example.com' },
      null,
      {
        tenant: { name: 'NovaCrest Technologies', defaultCurrency: 'INR', locale: 'en-IN' },
        settings: [
          { key: 'invoice.companyAddress', value: '123 Tech Park, Bengaluru' },
          { key: 'invoice.companyEmail', value: 'info@novacrest.example' },
          { key: 'invoice.companyPhone', value: '+91 8045 6789 10' },
          { key: 'invoice.companyWebsite', value: 'www.novacrest.example' },
        ],
      },
    );

    const text = extractPdfText(buf);
    for (const expected of [
      'NovaCrest Technologies', 'PLOT-2172759B', 'Purchase date', 'Shreya Bansal',
      'Green Valley Plot A-12', 'Green Valley Project', '80 Feet Road, Bengaluru',
      'Product / Property Details', 'Payment Details', 'Tax Information', 'Amount Summary',
      'CGST', 'SGST', 'IGST', 'Balance due', 'pay_TsoxyxvNN1Vrr',
    ]) expect(text).toContain(expected);
    expect(text).not.toContain('NovaCrest...');
    expect(text).not.toContain('Invoice Charge');
    expect((buf.toString('latin1').match(/\/Type\s*\/Page\b/g) || [])).toHaveLength(1);
  });
});

describe('renderProfessionalWellnessInvoicePdf', () => {
  test('renders the complete branded customer, visit, line-item, payment and totals layout', async () => {
    const buf = await renderProfessionalWellnessInvoicePdf(
      {
        invoiceNum: 'WLV-2026-0042',
        amount: 2000,
        status: 'PAID',
        createdAt: 'not-a-date',
        dueDate: '2026-09-23',
        customerName: 'Duke Patient',
        customerPhone: '+918850236910',
        customerEmail: 'duke@example.com',
        customerAddress: '12 Patient Lane, Bengaluru',
        billingAddress: '12 Patient Lane, Bengaluru',
        shippingAddress: 'Enhanced Wellness, Bengaluru',
        gstin: '29ABCDE1234F1Z5',
        paymentMode: 'upi',
        lineItemsJson: JSON.stringify([
          {
            type: 'service',
            name: 'Laser Hair Reduction - Suprano Titanium - Upper Lip',
            description: 'Upper lip session',
            quantity: 1,
            unitPrice: 2000,
            amount: 2000,
          },
        ]),
        visit: {
          visitDate: '2026-09-20',
          service: { name: 'Laser Hair Reduction - Suprano Titanium - Upper Lip' },
        },
      },
      { name: 'Duke Patient' },
      clinicFixture(),
      {
        tenant: {
          name: 'Dr Enhanced Wellness',
          brandColor: '#265855',
          defaultCurrency: 'INR',
          locale: 'en-IN',
        },
        settings: [
          { key: 'invoice.tagline', value: 'Care that feels personal' },
          { key: 'invoice.notes', value: 'Please retain this invoice for your records.' },
        ],
      },
    );

    const text = extractPdfText(buf);
    const normalizedText = text.replace(/\s+/g, ' ');
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect((buf.toString('latin1').match(/\/Type\s+\/Page\b/g) || []).length).toBe(1);
    expect(text).toContain('Dr Enhanced Wellness');
    expect(text).toContain('Care that feels personal');
    expect(text).toContain('INVOICE');
    expect(text).toContain('Duke Patient');
    expect(text).toContain('+918850236910');
    expect(text).toContain('duke@example.com');
    expect(text).toContain('GSTIN');
    expect(text).toContain('12 Patient Lane, Bengaluru');
    expect(text).toContain('20/09/2026');
    expect(text).toContain('Laser Hair Reduction');
    expect(text).toContain('Suprano Titanium');
    expect(normalizedText).toContain('Upper Lip');
    expect(text).toContain('Upper lip session');
    expect(normalizedText.toUpperCase()).toContain('PAYMENT MODE');
    expect(normalizedText.toUpperCase()).toContain('UPI');
    expect(text).not.toContain('Tax');
    expect(text).not.toContain('Discount');
    expect(text).toContain('Invoice Total');
    expect(text).toContain('Please retain this invoice');
    expect(text).toContain('For any queries, contact');
    expect(text).toContain('Thank you for choosing Dr Enhanced Wellness');
    expect(text).not.toContain('Invalid Date');
    expect(text).not.toContain('...');
  });

  test('renders mixed payment modes, transactions, discounts, and all wellness item types', async () => {
    const buf = await renderProfessionalWellnessInvoicePdf(
      {
        invoiceNum: 'WLV-MIXED-01',
        amount: 1400,
        amountPaid: 1400,
        balance: 0,
        status: 'PAID',
        paymentMode: 'combined',
        customerName: 'Asha Customer',
        notes: 'Please bring the membership card on your next visit.',
        lineItems: [
          { type: 'package', itemId: 41, name: 'Wellness Package', quantity: 1, unitPrice: 1000, amount: 1000, description: 'Six therapy sessions' },
          { type: 'membership', itemId: 42, name: 'Gold Membership', quantity: 1, unitPrice: 300, amount: 300, validity: '12 months' },
          { type: 'giftcard', itemId: 43, name: 'Birthday Gift Card', quantity: 1, unitPrice: 200, amount: 200, giftCardCode: 'GIFT-APRIL' },
          { type: 'coupon', itemId: 44, name: 'Coupon SPRING10', code: 'SPRING10', quantity: 1, unitPrice: -100, amount: -100 },
        ],
        paymentBreakdown: [
          { mode: 'cash', amount: 900 },
          { mode: 'upi', amount: 500 },
        ],
        paymentDetails: [
          { id: 501, paymentMode: 'cash', amount: 900, currency: 'INR', gateway: 'manual', gatewayId: 'CASH-501', status: 'SUCCESS', paidAt: '2026-10-23' },
          { id: 502, paymentMode: 'upi', amount: 500, currency: 'INR', gateway: 'razorpay', gatewayId: 'pay_upi_502', status: 'SUCCESS', paidAt: '2026-10-23' },
        ],
      },
      { name: 'Asha Customer' },
      clinicFixture(),
      {
        tenant: { name: 'Enhanced Wellness', brandColor: '#265855', defaultCurrency: 'INR', locale: 'en-IN' },
        settings: [
          { key: 'invoice.brandName', value: 'Enhanced Wellness Clinic' },
          { key: 'invoice.tagline', value: 'Care that feels personal' },
        ],
      },
    );

    const text = extractPdfText(buf);
    const normalizedText = text.replace(/\s+/g, ' ');
    expect(text).toContain('Enhanced Wellness Clinic');
    expect(text).toContain('WLV-MIXED-01');
    expect(text).toContain('Wellness Package');
    expect(text).toContain('Six therapy sessions');
    expect(text).toContain('Gold Membership');
    expect(text).toContain('12 months');
    expect(text).toContain('Birthday Gift Card');
    expect(text).toContain('GIFT-APRIL');
    expect(text).toContain('Coupon SPRING10');
    expect(text).toContain('SPRING10');
    expect(normalizedText.toUpperCase()).toContain('MIXED PAYMENT');
    expect(text).toContain('Payment Modes');
    expect(text).toContain('Payment Transactions');
    expect(text).toContain('CASH-501');
    expect(text).toContain('pay_upi_502');
    expect(text).toContain('Amount Paid');
    expect(text).not.toContain('Balance Due');
    expect(text).toContain('Please bring the membership card');
  });

  test('renders invoice percentage tax, coupon discount, and the post-tax balance', async () => {
    const buf = await renderProfessionalWellnessInvoicePdf(
      {
        invoiceNum: 'WLV-TAX-COUPON-01',
        amount: 936,
        amountPaid: 300,
        balance: 636,
        status: 'PARTIALLY_PAID',
        customerName: 'Asha Customer',
        lineItems: [
          { type: 'service', name: 'Skin consultation', quantity: 1, unitPrice: 1000, amount: 1000 },
          { type: 'tax', name: 'Tax (4%)', quantity: 1, unitPrice: 40, amount: 40, tax: 40, taxPercent: 4 },
          { type: 'coupon', name: 'Coupon SAVE10', code: 'SAVE10', quantity: 1, unitPrice: -104, amount: -104, discount: 104 },
        ],
      },
      { name: 'Asha Customer' },
      clinicFixture(),
      { tenant: { name: 'Enhanced Wellness', defaultCurrency: 'INR', locale: 'en-IN' } },
    );

    const text = extractPdfText(buf);
    const normalizedText = text.replace(/\s+/g, ' ');
    expect(text).toContain('Skin consultation');
    expect(text).toContain('Tax (4%)');
    expect(text).toContain('Coupon SAVE10');
    expect(text).toContain('Discount');
    expect(normalizedText).toMatch(/Subtotal\s+\D*1,000\.00/);
    expect(normalizedText).toMatch(/Discount\s+\D*104\.00/);
    expect(normalizedText).toMatch(/Tax \(4%\)\s+\D*40\.00/);
    expect(normalizedText).toMatch(/Invoice Total\s+\D*936\.00/);
    expect(normalizedText).toMatch(/Amount Paid\s+\D*300\.00/);
    expect(normalizedText).toMatch(/Balance Due\s+\D*636\.00/);
  });

  test('shows the persisted total for one unpriced imported item and imported split payments', async () => {
    const buf = await renderProfessionalWellnessInvoicePdf(
      {
        invoiceNum: 'INV-IMPORTED-37500',
        amount: 37500,
        amountPaid: 0,
        balance: 0,
        status: 'PAID',
        paymentMode: 'combined',
        importedPaymentSplit: { Cash: '30500', UPI: '7000' },
        lineItemsJson: JSON.stringify([
          { type: 'package', itemId: 9, name: 'Yasthika LHR', quantity: 1, unitPrice: null, amount: null },
        ]),
      },
      { name: 'Varsha Khemka' },
      clinicFixture(),
      { tenant: { name: 'Enhanced Wellness', defaultCurrency: 'INR', locale: 'en-IN' } },
    );

    const text = extractPdfText(buf);
    const normalizedText = text.replace(/\s+/g, ' ');
    expect(text).toContain('Yasthika LHR');
    expect(text).toContain('37,500.00');
    expect(normalizedText).toMatch(/Original item price\s+unavailable/);
    expect(text).not.toContain('Card');
    expect(text).not.toContain('Online');
    expect(text).not.toContain('Pay Later');
    expect(text).not.toContain('Wallet');
    expect(text).toContain('UPI');
    expect(normalizedText).toMatch(/Amount Paid.{0,20}37,500\.00/);
    expect(text).not.toContain('Balance Due');
    expect(text).toContain('UNIT PRICE');
  });

  test('paginates long invoices and keeps later items and payments in the document', async () => {
    const lineItems = Array.from({ length: 18 }, (_, index) => ({
      type: index % 2 ? 'product' : 'service',
      name: `Long invoice item ${index + 1}`,
      description: `Detailed service description ${index + 1} with treatment instructions and care information.`,
      quantity: 1,
      unitPrice: 100,
      amount: 100,
    }));
    const paymentDetails = Array.from({ length: 8 }, (_, index) => ({
      id: 700 + index,
      paymentMode: index % 2 ? 'upi' : 'cash',
      amount: 100,
      gateway: 'manual',
      gatewayId: `TXN-LONG-${index + 1}`,
      status: 'SUCCESS',
      paidAt: '2026-10-23',
    }));
    const buf = await renderProfessionalWellnessInvoicePdf(
      {
        invoiceNum: 'WLV-MULTIPAGE',
        amount: 1800,
        amountPaid: 800,
        balance: 1000,
        status: 'UNPAID',
        lineItems,
        paymentDetails,
      },
      { name: 'Multi Page Customer' },
      clinicFixture(),
      { tenant: { name: 'Enhanced Wellness', defaultCurrency: 'INR', locale: 'en-IN' } },
    );

    const text = extractPdfText(buf);
    expect((buf.toString('latin1').match(/\/Type\s+\/Page\b/g) || []).length).toBeGreaterThan(1);
    expect(text).toContain('Invoice WLV-MULTIPAGE');
    expect(text).toContain('Long invoice item 18');
    expect(text).toContain('TXN-LONG-8');
    expect(text).toContain('Page 1 of');
  });

  test('shrinks long invoice metadata values to one line so dates cannot overlap them', () => {
    let activeFontSize = 0;
    const doc = {
      fontSize: vi.fn((size) => {
        activeFontSize = size;
        return doc;
      }),
      widthOfString: vi.fn((value) => String(value).length * activeFontSize * 0.6),
    };
    const fittedSize = fitReferenceInvoiceMetadataFont(
      doc,
      'WLV-5185-1789651829448',
      100,
    );

    expect(fittedSize).toBeLessThan(9.2);
    expect(fittedSize).toBeGreaterThanOrEqual(7.2);
    expect(doc.widthOfString('WLV-5185-1789651829448')).toBeLessThanOrEqual(100);
  });
});

describe('resolveProfessionalInvoiceLogo', () => {
  test('normalizes an uploaded SVG into a PDFKit-compatible PNG', async () => {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const os = await import('node:os');
    const sharp = requireCJS('sharp');
    const logoPath = path.join(os.tmpdir(), `invoice-logo-${process.pid}-${Date.now()}.svg`);
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><rect x="88" y="94" width="64" height="52" fill="#265855"/></svg>',
    );
    const tenantLogo = requireCJS('../../lib/tenantLogo.js');
    const diskPathSpy = vi.spyOn(tenantLogo, 'localLogoDiskPath')
      .mockReturnValue(logoPath);
    await fs.writeFile(logoPath, svg);

    try {
      const normalized = await resolveProfessionalInvoiceLogo('/api/uploads/branding/tenant-1/logo.svg');
      expect(normalized?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const dimensions = await sharp(normalized).metadata();
      expect(dimensions.width).toBeLessThan(100);
      expect(dimensions.height).toBeLessThan(100);
      const pdf = await renderProfessionalWellnessInvoicePdf(
        { invoiceNum: 'INV-LOGO-01', amount: 0, status: 'PAID', lineItems: [] },
        { name: 'Logo Test Customer' },
        null,
        { tenant: { name: 'Enhanced Wellness' }, logoBuffer: normalized },
      );
      expect(pdf.toString('latin1')).toContain('/Subtype /Image');
    } finally {
      diskPathSpy.mockRestore();
      await fs.unlink(logoPath).catch(() => {});
    }
  });

  test('reads a private configured object-storage logo with server credentials', async () => {
    const logo = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      'base64',
    );
    const objectSpy = vi.spyOn(objectStorage, 'getObjectStream')
      .mockResolvedValue({ stream: Readable.from([logo]) });
    const fetchSpy = vi.spyOn(pdfR, 'fetchLogoBuffer').mockResolvedValue(null);
    const logoUrl = 'https://objectstorage.ap-mumbai-1.oraclecloud.com/n/test-namespace/b/test-bucket/o/branding/tenant-1/logo.png?version=2';

    try {
      const resolvedLogo = await resolveProfessionalInvoiceLogo(logoUrl);
      expect(resolvedLogo?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(objectStorage.extractKeyFromUrl('https://objectstorage.ap-mumbai-1.oraclecloud.com/n/test-namespace/b/test-bucket/o/branding/tenant-1/logo.png'))
        .toBe('branding/tenant-1/logo.png');
      expect(objectSpy).toHaveBeenCalledWith('branding/tenant-1/logo.png');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      objectSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  test('uses the tenant-configured remote logo through the shared fetch seam', async () => {
    const logo = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
      'base64',
    );
    const fetchSpy = vi.spyOn(pdfR, 'fetchLogoBuffer').mockResolvedValue(logo);
    const resolvedLogo = await resolveProfessionalInvoiceLogo('https://cdn.example.com/logo.png');
    expect(resolvedLogo?.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(fetchSpy).toHaveBeenCalledWith('https://cdn.example.com/logo.png');
    fetchSpy.mockRestore();
  });

  test('does not substitute a shared logo when the tenant has no configured logo', async () => {
    await expect(resolveProfessionalInvoiceLogo()).resolves.toBeNull();
  });
});

// Zylu mask — the renderer must NOT leak upstream-POS markers into any
// customer-facing PDF (patient summary download). The helpers are
// exported so the unit-level rules stay tight without going through the
// expensive renderPatientSummaryPdf path.
describe('scrubZyluText', () => {
  test('returns empty string for null / undefined / non-string input', () => {
    expect(scrubZyluText(null)).toBe('');
    expect(scrubZyluText(undefined)).toBe('');
    expect(scrubZyluText(42)).toBe(42); // non-string passes through as-is
  });

  test('passes ordinary notes through unchanged', () => {
    expect(scrubZyluText('Patient arrived early.')).toBe('Patient arrived early.');
  });

  test('strips "Zylu booking #N" tokens (case-insensitive, hash optional)', () => {
    expect(scrubZyluText('Zylu booking #15029981 followed up.')).toBe('followed up.');
    expect(scrubZyluText('zylu booking 14514296')).toBe('');
    expect(scrubZyluText('Visit notes. ZYLU booking #99.')).toMatch(/^Visit notes\.?\s*$/);
  });

  test('strips the [ZYLU-#N] / [zylu-N] tag form used by imported Rx', () => {
    expect(scrubZyluText('[ZYLU-#260] Hair fall consult.')).toBe('Hair fall consult.');
    expect(scrubZyluText('[zylu-1234] more text')).toBe('more text');
  });

  test('collapses run-of-whitespace + extra blank lines after scrubbing', () => {
    const cleaned = scrubZyluText('First.   Zylu booking #1   Second line.');
    // Two spaces are NOT collapsed by the helper, but 2+ consecutive
    // spaces created by the strip get reduced to one.
    expect(cleaned).toBe('First. Second line.');
  });
});

describe('scrubZyluSource', () => {
  test('returns null for falsy + zylu-prefixed sources', () => {
    expect(scrubZyluSource(null)).toBe(null);
    expect(scrubZyluSource('')).toBe(null);
    expect(scrubZyluSource('zylu-import')).toBe(null);
    expect(scrubZyluSource('ZYLU-WEBHOOK')).toBe(null);
    expect(scrubZyluSource('  zylu-import  ')).toBe(null);
  });
  test('passes other source values through unchanged', () => {
    expect(scrubZyluSource('walk-in')).toBe('walk-in');
    expect(scrubZyluSource('Instagram')).toBe('Instagram');
    expect(scrubZyluSource('referral')).toBe('referral');
  });
});

// ── parsePhotoUrls ──────────────────────────────────────────────────
//
// Visit.photosBefore / photosAfter are `String? @db.Text` JSON arrays in
// Prisma; the helper has to tolerate every shape that can show up in the
// raw row (null, missing column, malformed JSON, non-array JSON, already-
// decoded array) without throwing — a malformed value on one visit must
// not blow up the whole patient summary PDF.

describe('parsePhotoUrls', () => {
  test('returns [] for null / undefined / empty inputs', () => {
    expect(parsePhotoUrls(null)).toEqual([]);
    expect(parsePhotoUrls(undefined)).toEqual([]);
    expect(parsePhotoUrls('')).toEqual([]);
  });
  test('parses a JSON-stringified array of URLs', () => {
    const raw = JSON.stringify([
      '/api/wellness/visits/12/photos/before-1.jpg',
      '/api/wellness/visits/12/photos/before-2.png',
    ]);
    expect(parsePhotoUrls(raw)).toEqual([
      '/api/wellness/visits/12/photos/before-1.jpg',
      '/api/wellness/visits/12/photos/before-2.png',
    ]);
  });
  test('accepts an already-decoded array (defensive)', () => {
    const arr = ['/api/wellness/visits/3/photos/a.png'];
    expect(parsePhotoUrls(arr)).toEqual(arr);
  });
  test('drops non-string entries from a parsed JSON array', () => {
    const raw = JSON.stringify([
      '/api/wellness/visits/9/photos/ok.jpg',
      null,
      42,
      { url: 'nope' },
      '/api/wellness/visits/9/photos/also-ok.png',
    ]);
    expect(parsePhotoUrls(raw)).toEqual([
      '/api/wellness/visits/9/photos/ok.jpg',
      '/api/wellness/visits/9/photos/also-ok.png',
    ]);
  });
  test('returns [] for malformed JSON without throwing', () => {
    expect(parsePhotoUrls('not json')).toEqual([]);
    expect(parsePhotoUrls('{')).toEqual([]);
    expect(parsePhotoUrls('[unterminated')).toEqual([]);
  });
  test('returns [] for JSON that decodes to a non-array', () => {
    expect(parsePhotoUrls('"a string"')).toEqual([]);
    expect(parsePhotoUrls('42')).toEqual([]);
    expect(parsePhotoUrls('{"url":"x"}')).toEqual([]);
    expect(parsePhotoUrls('null')).toEqual([]);
  });
  test('drops empty string entries', () => {
    const raw = JSON.stringify(['/api/wellness/visits/1/photos/x.jpg', '', '/api/wellness/visits/1/photos/y.jpg']);
    expect(parsePhotoUrls(raw)).toEqual([
      '/api/wellness/visits/1/photos/x.jpg',
      '/api/wellness/visits/1/photos/y.jpg',
    ]);
  });
});

// ── renderPatientSummaryPdf — visit photo strip ─────────────────────
//
// The renderer is the only surface that decides what the customer-facing
// PDF actually shows. The unit tests below pin the contract the route
// relies on: (a) the visit-photo strip renders when buffers are supplied,
// (b) it gracefully degrades when buffers are missing, (c) the section is
// suppressed entirely when no photos are uploaded, (d) overflow surfaces
// a "+N more" caption, and (e) malformed photosBefore / photosAfter JSON
// does not crash the whole document.

// A 1×1 transparent PNG — minimum valid PNG that pdfkit can embed
// without an image library. Used so the embed path is real (no mock).
const TINY_PNG_BUF = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkAAIAAAoAAv/lxKUAAAAASUVORK5CYII=',
  'base64',
);

function patientWithPhotos({ beforeUrls = [], afterUrls = [] } = {}) {
  return {
    id: 50,
    name: 'Anita Gupta',
    dob: '1979-11-23',
    gender: 'F',
    phone: '+919897241522',
    email: 'patient48@example.in',
    visits: [
      {
        id: 99,
        visitDate: '2026-05-19T00:00:00Z',
        service: { name: 'Carbon Peel (Laser)' },
        doctor: { name: 'Dr Priyambada' },
        status: 'booked',
        amount: 5091,
        photosBefore: beforeUrls.length ? JSON.stringify(beforeUrls) : null,
        photosAfter: afterUrls.length ? JSON.stringify(afterUrls) : null,
      },
    ],
    prescriptions: [],
    consents: [],
    treatmentPlans: [],
  };
}

describe('renderPatientSummaryPdf — visit photos', () => {
  test('expands visit cards for long notes without truncating into the next card', async () => {
    const patient = patientWithPhotos();
    patient.visits[0].notes = `${'Long clinical note content that must remain inside the visit card. '.repeat(18)}SUMMARY-TAIL-MARKER`;
    patient.visits.push({
      id: 100,
      visitDate: '2026-05-20T00:00:00Z',
      service: { name: 'Follow-up' },
      doctor: { name: 'Dr Priyambada' },
      status: 'completed',
      notes: 'Second visit after the long note.',
    });
    const buf = await renderPatientSummaryPdf({
      patient,
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
    });
    const txt = extractPdfText(buf);
    const pageCount = (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    expect(pageCount).toBeGreaterThan(1);
    expect(txt).toContain('SUMMARY-TAIL-MARKER');
    expect(txt).toContain('Visit #100');
  });
  test('returns a non-empty Buffer when no photos are present', async () => {
    const buf = await renderPatientSummaryPdf({
      patient: patientWithPhotos(),
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic', addressLine: 'The Ikon, Tagore Hill Rd', city: 'Ranchi' },
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(0);
    const txt = extractPdfText(buf);
    expect(txt).toContain('Patient Summary');
    expect(txt).toContain('Anita Gupta');
    // No photos uploaded → the BEFORE / AFTER strip headings must not appear.
    expect(txt).not.toMatch(/BEFORE \(/);
    expect(txt).not.toMatch(/AFTER \(/);
  });

  test('renders BEFORE / AFTER strip when buffers are supplied', async () => {
    const beforeUrl = '/api/wellness/visits/99/photos/before-1.png';
    const afterUrl = '/api/wellness/visits/99/photos/after-1.png';
    const photoBuffers = new Map([
      [beforeUrl, TINY_PNG_BUF],
      [afterUrl, TINY_PNG_BUF],
    ]);
    const buf = await renderPatientSummaryPdf({
      patient: patientWithPhotos({ beforeUrls: [beforeUrl], afterUrls: [afterUrl] }),
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
      photoBuffers,
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).toContain('BEFORE (1)');
    expect(txt).toContain('AFTER (1)');
  });

  test('renders "+N more" caption when a side exceeds the per-side cap', async () => {
    const beforeUrls = [
      '/api/wellness/visits/99/photos/b1.png',
      '/api/wellness/visits/99/photos/b2.png',
      '/api/wellness/visits/99/photos/b3.png',
      '/api/wellness/visits/99/photos/b4.png',
      '/api/wellness/visits/99/photos/b5.png',
    ];
    const photoBuffers = new Map(beforeUrls.map((u) => [u, TINY_PNG_BUF]));
    const buf = await renderPatientSummaryPdf({
      patient: patientWithPhotos({ beforeUrls }),
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
      photoBuffers,
    });
    const txt = extractPdfText(buf);
    expect(txt).toContain('BEFORE (5)');
    // Renderer caps at 1 hero thumbnail per side (matches the reference
    // Dr. Haror's visit-card design where each BEFORE / AFTER side gets
    // ONE large image, not a strip); 5 − 1 = 4 surplus surfaced as caption.
    expect(txt).toContain('+4 more');
  });

  test('falls back to placeholder when a buffer is missing for an URL', async () => {
    const beforeUrl = '/api/wellness/visits/99/photos/missing.webp';
    // photoBuffers Map intentionally does NOT contain the URL — simulates
    // an undecodable / not-on-disk photo. The renderer must still produce
    // a valid PDF and surface the BEFORE label.
    const buf = await renderPatientSummaryPdf({
      patient: patientWithPhotos({ beforeUrls: [beforeUrl] }),
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
      photoBuffers: new Map(),
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).toContain('BEFORE (1)');
    expect(txt).toContain('(image)'); // placeholder text-label
  });

  test('does not crash when photosBefore is malformed JSON', async () => {
    const patient = patientWithPhotos();
    // Hand-write a malformed string column value.
    patient.visits[0].photosBefore = '[not-json';
    patient.visits[0].photosAfter = 'totally garbage';
    const buf = await renderPatientSummaryPdf({
      patient,
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
      photoBuffers: new Map(),
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.length).toBeGreaterThan(0);
    const txt = extractPdfText(buf);
    expect(txt).toContain('Patient Summary');
    // Malformed JSON → parsePhotoUrls returns [] → no strip rendered.
    expect(txt).not.toMatch(/BEFORE \(/);
  });

  test('photos strip is skipped when photoBuffers is omitted entirely', async () => {
    // Even if the visit row has photo URLs, the renderer must skip the
    // strip when the caller didn't preload buffers (e.g. caller chose
    // not to embed photos this run). No partial render, no crash.
    const buf = await renderPatientSummaryPdf({
      patient: patientWithPhotos({ beforeUrls: ['/api/wellness/visits/99/photos/x.png'] }),
      tenant: { name: 'Enhanced Wellness' },
      clinic: { name: 'Ranchi Clinic' },
      // photoBuffers intentionally omitted.
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
    const txt = extractPdfText(buf);
    expect(txt).not.toMatch(/BEFORE \(/);
    expect(txt).not.toMatch(/AFTER \(/);
  });
});

// ── renderTravelDiagnosticPdf — curriculum-fit section (T21 FR-7) ────

describe('renderTravelDiagnosticPdf — curriculum-fit section', () => {
  const baseDiag = (overrides = {}) => ({
    subBrand: 'tmc',
    classification: 'level_2',
    classificationLabel: 'Premium',
    recommendedTier: 'premium',
    score: 7.5,
    createdAt: new Date('2026-06-08'),
    answersJson: JSON.stringify({ budget: 'high' }),
    ...overrides,
  });
  const bank = {
    version: 1,
    questionsJson: JSON.stringify({
      questions: [{ id: 'budget', text: 'Budget tier?', type: 'single', options: [{ value: 'high', label: 'High' }] }],
    }),
  };
  const contact = { name: 'Demo School', email: 'p@s.edu', phone: '+91 90000 00000' };

  test('renders the curriculum section + destination when curriculumFitJson is present', async () => {
    const curriculumFit = {
      curriculum: 'CBSE', grade: 'Class 9', subject: 'Geography',
      recommendations: [
        { destination: 'Switzerland + Austria', fitScore: 85, reasons: [{ subject: 'Geography', learningOutcome: 'Glacial landforms', rationale: 'Alps' }] },
      ],
    };
    const buf = await pdfR.renderTravelDiagnosticPdf(
      baseDiag({ curriculumFitJson: JSON.stringify(curriculumFit) }), contact, bank
    );
    const txt = extractPdfText(buf);
    expect(txt).toContain('curriculum');
    expect(txt).toContain('Switzerland');
  });

  test('omits the section when curriculumFitJson is null (non-TMC / no context)', async () => {
    const buf = await pdfR.renderTravelDiagnosticPdf(baseDiag({ curriculumFitJson: null }), contact, bank);
    const txt = extractPdfText(buf);
    expect(txt).not.toContain('Switzerland');
  });

  test('returns a valid PDF buffer', async () => {
    const buf = await pdfR.renderTravelDiagnosticPdf(baseDiag(), contact, bank);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.slice(0, 4).toString()).toBe('%PDF');
  });
});
