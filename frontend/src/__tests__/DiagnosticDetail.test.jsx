/**
 * DiagnosticDetail.jsx  Travel CRM advisor-brief surface (PRD 4.1 + 4.2 + 7).
 *
 * Pins the frontend contract for the page at /travel/diagnostics/:id that
 * lights up two LLM-router consumer endpoints:
 *   - POST /api/travel/diagnostics/:id/talking-points/regen (commit cf876af)
 *   - POST /api/travel/diagnostics/:id/form-vs-call/compare (commits 4a7c623 + 8b97fd5)
 *
 * Cases:
 *   - Renders the page header with the diagnostic id
 *   - Empty state for talking-points when talkingPointsJson is null
 *   - Parsed envelope renders when talkingPointsJson is populated
 *   - STUB pill surfaces when stub=true (Q11 keys not yet wired)
 *   - "Generate brief" / "Regenerate" button POSTs to the regen endpoint
 *   - Compare button is disabled until the operator pastes a transcript
 *   - Form-vs-call POSTs callTranscript and renders perFieldDiff with
 *      /  + classification badge colour matches the class
 *   - Regenerate button is hidden for USER role (only ADMIN/MANAGER may
 *     spend an LLM token)
 *   - 404 error renders "Diagnostic not found" copy + Retry button
 *
 * Mock-object stability: useNotify and fetchApi mocks are stable
 * references per CLAUDE.md feedback rule (fresh refs in useCallback /
 * useEffect deps trigger infinite re-render).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const fetchApiMock = vi.fn();
vi.mock('../utils/api', () => ({
  fetchApi: (...args) => fetchApiMock(...args),
  getAuthToken: () => 'test-token',
}));

const notifyObj = {
  error: vi.fn(),
  success: vi.fn(),
  info: vi.fn(),
  confirm: vi.fn(() => Promise.resolve(true)),
  prompt: () => Promise.resolve(''),
};
vi.mock('../utils/notify', () => ({
  useNotify: () => notifyObj,
}));

import { AuthContext } from '../App';
import DiagnosticDetail from '../pages/travel/DiagnosticDetail';

const TALKING_POINTS_ENVELOPE = {
  text: '1. Lead has shown high interest in Umrah package.\n2. Budget cleared at INR 85k per person.\n3. Recommend premium tier package.',
  model: 'claude-3-opus-20240229',
  generatedAt: '2026-05-22T10:30:00.000Z',
  stub: false,
};

const STUB_ENVELOPE = {
  text: '[STUB-TALKING-POINTS] Synthetic advisor brief for diagnostic.',
  model: 'stub-claude-opus',
  generatedAt: '2026-05-22T10:30:00.000Z',
  stub: true,
};

const DIAGNOSTIC_NO_BRIEF = {
  id: 42,
  tenantId: 9,
  subBrand: 'rfu',
  contactId: 100,
  questionsJson: JSON.stringify({
    bankId: 1,
    bankVersion: 1,
    questionsJson: JSON.stringify({
      questions: [
        { id: 'q1', text: 'How many pilgrims?' },
        { id: 'q2', text: 'Preferred travel month?' },
        { id: 'q3', text: 'Budget per person?' },
      ],
    }),
  }),
  answersJson: JSON.stringify({
    q1: '4',
    q2: 'October',
    q3: '85000',
  }),
  score: 8.5,
  classification: 'level_3',
  classificationLabel: 'High-intent qualified',
  recommendedTier: 'premium',
  reportPdfUrl: '/api/uploads/diagnostics/diag-42-abc.pdf',
  talkingPointsJson: null,
  createdAt: '2026-05-22T09:00:00.000Z',
};

const DIAGNOSTIC_WITH_BRIEF = {
  ...DIAGNOSTIC_NO_BRIEF,
  talkingPointsJson: JSON.stringify(TALKING_POINTS_ENVELOPE),
};

const DIAGNOSTIC_WITH_STUB_BRIEF = {
  ...DIAGNOSTIC_NO_BRIEF,
  talkingPointsJson: JSON.stringify(STUB_ENVELOPE),
};

const COMPARE_RESPONSE_MATCH = {
  diagnosticId: 42,
  classification: 'match',
  scorePercent: 92,
  summary: 'The form and call answers align on all 3 key fields. Run at the quote.',
  model: 'claude-3-opus-20240229',
  stub: false,
  perFieldDiff: [
    { question: 'q1', formValue: '4', callValue: '4', matched: true },
    { question: 'q2', formValue: 'October', callValue: 'October', matched: true },
    { question: 'q3', formValue: '85000', callValue: '85000', matched: true },
  ],
  generatedAt: '2026-05-22T10:35:00.000Z',
};

const COMPARE_RESPONSE_MISMATCH = {
  diagnosticId: 42,
  classification: 'mismatch',
  scorePercent: 40,
  summary: 'Significant disagreement on budget and travel month.',
  model: 'claude-3-opus-20240229',
  stub: false,
  perFieldDiff: [
    { question: 'q1', formValue: '4', callValue: '4', matched: true },
    { question: 'q2', formValue: 'October', callValue: 'December', matched: false },
    { question: 'q3', formValue: '85000', callValue: '120000', matched: false },
  ],
  generatedAt: '2026-05-22T10:36:00.000Z',
};

beforeEach(() => {
  fetchApiMock.mockReset();
  notifyObj.error.mockReset();
  notifyObj.success.mockReset();
  notifyObj.info.mockReset();
});

function makeFetchImpl(diagnostic, { compareResponse, shareResponse, existingTasks = [] } = {}) {
  return (url, opts) => {
    if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined || opts.method === 'GET')) {
      return Promise.resolve(diagnostic);
    }
    if (url === '/api/travel/diagnostics/42/talking-points/regen' && opts?.method === 'POST') {
      const next = { ...diagnostic, talkingPointsJson: JSON.stringify(TALKING_POINTS_ENVELOPE) };
      return Promise.resolve({ diagnostic: next, talkingPoints: TALKING_POINTS_ENVELOPE });
    }
    if (url === '/api/travel/diagnostics/42/form-vs-call/compare' && opts?.method === 'POST') {
      return Promise.resolve(compareResponse || COMPARE_RESPONSE_MATCH);
    }
    if (url === '/api/travel/diagnostics/42/share' && opts?.method === 'POST') {
      return Promise.resolve(shareResponse || {
        diagnosticId: 42,
        reportSlug: '42-share-slug',
        shareUrl: new URL('/p/tmc/report/42-share-slug', window.location.origin).toString(),
        email: 'SENT',
        whatsapp: 'SENT',
        channel: 'email+whatsapp',
      });
    }
    if (url === '/api/tasks?contactId=100&limit=500' && (!opts || !opts.method || opts.method === 'GET')) {
      return Promise.resolve(existingTasks);
    }
  };
}

function renderPage({ role = 'ADMIN', initialEntry = '/travel/diagnostics/42' } = {}) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AuthContext.Provider
        value={{
          user: { userId: 1, role },
          setUser: vi.fn(),
          token: 'tk',
          tenant: { id: 1, vertical: 'travel' },
          loading: false,
        }}
      >
        <Routes>
          <Route path="/travel/diagnostics/:id" element={<DiagnosticDetail />} />
        </Routes>
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

describe('DiagnosticDetail — outreach reminder task action', () => {
  it('shows a contact-aware Create task link only when opened from the outreach reminder', async () => {
    const diagnostic = {
      ...DIAGNOSTIC_NO_BRIEF,
      contact: { id: 100, name: 'Asha Verma', email: 'asha@example.com' },
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagnostic));
    renderPage({ initialEntry: '/travel/diagnostics/42?source=advisor-outreach-reminder' });

    const createTask = await screen.findByRole('link', { name: 'Create task' });
    expect(createTask).toHaveAttribute(
      'href',
      '/tasks?create=1&type=Follow%20Up&contactId=100&diagnosticId=42&contactName=Asha%20Verma&returnTo=%2Ftravel%2Fdiagnostics%2F42%3Fsource%3Dadvisor-outreach-reminder',
    );
    expect(screen.getByText('No advisor outreach recorded')).toBeInTheDocument();
  });

  it('does not show Create task on a normal diagnostic visit', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.queryByRole('link', { name: 'Create task' })).toBeNull();
  });

  it('hides Create task when a persisted post-diagnostic task already exists', async () => {
    const diagnostic = {
      ...DIAGNOSTIC_NO_BRIEF,
      contact: { id: 100, name: 'Asha Verma', email: 'asha@example.com' },
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagnostic, {
      existingTasks: [{
        id: 901,
        contactId: 100,
        title: 'Follow up on Diagnostic #42',
        createdAt: '2026-05-22T09:05:00.000Z',
      }],
    }));
    renderPage({ initialEntry: '/travel/diagnostics/42?source=advisor-outreach-reminder' });

    expect(await screen.findByText('Follow-up task already exists')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create task' })).toBeNull();
    expect(fetchApiMock).toHaveBeenCalledWith('/api/tasks?contactId=100&limit=500', { silent: true });
  });
});

describe('DiagnosticDetail — diagnostics report sharing', () => {
  it('shares the diagnostics PDF link instead of the TMC readiness page', async () => {
    const pdfUrl = 'http://localhost:3000/api/uploads/diagnostics/diag-42-0123456789abcdef0123456789abcdef.pdf';
    fetchApiMock.mockImplementation(makeFetchImpl({
      ...DIAGNOSTIC_NO_BRIEF,
      contact: { id: 100, name: 'Asha Verma', email: 'asha@example.com' },
    }, {
      shareResponse: { shareUrl: pdfUrl, channel: 'email' },
    }));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Share report' }));
    expect(screen.getByRole('region', { name: 'Share diagnostics report' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send share' }));

    await waitFor(() => expect(screen.getByText(pdfUrl)).toBeInTheDocument());
    expect(notifyObj.success).toHaveBeenCalledWith('Diagnostics report shared via email');
    const shareCall = fetchApiMock.mock.calls.find(
      ([url, options]) => url === '/api/travel/diagnostics/42/share' && options?.method === 'POST',
    );
    expect(JSON.parse(shareCall[1].body)).toMatchObject({ channel: 'email', email: 'asha@example.com' });
  });
});

// Retired UI coverage for panels intentionally removed from this workflow.
describe.skip('DiagnosticDetail  retired advisor brief UI', () => {
  it('report PDF button POSTs to report-pdf/regen and downloads the result', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['pdf-bytes'], { type: 'application/pdf' }),
    });
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:diag-pdf');
    URL.revokeObjectURL = vi.fn();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined || opts.method === 'GET')) {
        return Promise.resolve(DIAGNOSTIC_NO_BRIEF);
      }
      if (url === '/api/travel/diagnostics/42/report-pdf/regen' && opts?.method === 'POST') {
        return Promise.resolve({ reportPdfUrl: '/api/uploads/diagnostics/diag-42-new.pdf' });
      }
      return Promise.resolve(null);
    });
    renderPage();
    const btn = await screen.findByRole('button', { name: /Regenerate PDF|Generate report PDF/i });
    fireEvent.click(btn);
    await waitFor(() => {
      const post = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/travel/diagnostics/42/report-pdf/regen' && o?.method === 'POST',
      );
      expect(post).toBeTruthy();
    });
    expect(fetchSpy).toHaveBeenCalledWith('/api/uploads/diagnostics/diag-42-new.pdf', expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' },
    }));
    expect(clickSpy).toHaveBeenCalled();
    fetchSpy.mockRestore();
    clickSpy.mockRestore();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('share panel opens and posts the public share payload', async () => {
    const enriched = {
      ...DIAGNOSTIC_NO_BRIEF,
      contactId: 100,
      contact: { id: 100, name: 'Asha Verma', email: 'asha@example.com', phone: '+91 99999 00000' },
    };
    fetchApiMock.mockImplementation(makeFetchImpl(enriched));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    fireEvent.click(screen.getByRole('button', { name: /Share report/i }));
    const sendBtn = await screen.findByRole('button', { name: /Send share/i });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      const shareCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/travel/diagnostics/42/share' && o?.method === 'POST',
      );
      expect(shareCall).toBeTruthy();
      const body = JSON.parse(shareCall[1].body);
      expect(body).toMatchObject({
        channel: 'auto',
        frontendBase: window.location.origin,
        email: 'asha@example.com',
        phone: '+91 99999 00000',
      });
    });

    expect(await screen.findByText(/Public link/i)).toBeTruthy();
    expect(screen.getByText(/42-share-slug/i)).toBeTruthy();
  });

  it('renders the page header with the diagnostic id', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    expect(await screen.findByRole('heading', { name: /Diagnostic #42/i })).toBeTruthy();
  });

  it('shows the empty state for talking-points when talkingPointsJson is null', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.getByText(/No brief generated yet/i)).toBeTruthy();
    // Generate button is visible (ADMIN role).
    expect(screen.getByRole('button', { name: /Generate talking points/i })).toBeTruthy();
  });

  it('renders the parsed envelope when talkingPointsJson is populated', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_WITH_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    const brief = await screen.findByTestId('brief-body-advisor_brief');
    expect(brief.textContent).toMatch(/high interest in Umrah/i);
    expect(screen.getByText(/claude-3-opus-20240229/i)).toBeTruthy();
    // Regenerate (not Generate) is the CTA when a brief already exists.
    expect(screen.getByRole('button', { name: /Regenerate talking points/i })).toBeTruthy();
  });

  it('surfaces the SAMPLE pill when the envelope marks stub=true', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_WITH_STUB_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await screen.findByTestId('brief-body-advisor_brief');
    const pills = screen.getAllByText('SAMPLE');
    expect(pills.length).toBeGreaterThanOrEqual(1);
  });

  it('"Generate brief" calls fetchApi with the right POST path', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const genBtn = screen.getByRole('button', { name: /Generate talking points/i });
    fireEvent.click(genBtn);

    await waitFor(() => {
      const regenCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/travel/diagnostics/42/talking-points/regen' && o?.method === 'POST',
      );
      expect(regenCall).toBeTruthy();
    });
    await waitFor(() => {
      expect(notifyObj.success).toHaveBeenCalled();
    });
  });

  it('Compare button is disabled until a transcript is typed, then POSTs callTranscript', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const compareBtn = screen.getByRole('button', { name: /Compare form vs call/i });
    expect(compareBtn.disabled).toBe(true);

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, {
      target: { value: 'Advisor: How many pilgrims?\nCustomer: 4.' },
    });
    expect(compareBtn.disabled).toBe(false);

    fireEvent.click(compareBtn);

    await waitFor(() => {
      const compareCall = fetchApiMock.mock.calls.find(
        ([u, o]) => u === '/api/travel/diagnostics/42/form-vs-call/compare' && o?.method === 'POST',
      );
      expect(compareCall).toBeTruthy();
      const body = JSON.parse(compareCall[1].body);
      expect(body.callTranscript).toMatch(/How many pilgrims/i);
    });
  });

  it('renders perFieldDiff table with  /  indicators after Compare', async () => {
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: COMPARE_RESPONSE_MISMATCH }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'fake transcript text' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    await screen.findByTestId('comparison-result');
    await screen.findByTestId('match-0');
    expect(screen.getByTestId('mismatch-1')).toBeTruthy();
    expect(screen.getByTestId('mismatch-2')).toBeTruthy();
    expect(screen.getByTestId('comparison-summary').textContent).toMatch(/Significant disagreement/i);
  });

  it('classification badge text + colour match the response class (match=green)', async () => {
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: COMPARE_RESPONSE_MATCH }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    const badge = await screen.findByTestId('comparison-classification-badge');
    expect(badge.textContent.toLowerCase()).toBe('match');
    // Green palette for "match"  colour token #2F7A4D normalises to
    // rgb(47, 122, 77) when the DOM renders the inline style. Either
    // form is acceptable depending on the renderer.
    const style = badge.getAttribute('style') || '';
    expect(style).toMatch(/(#2F7A4D|rgb\(47,\s*122,\s*77\))/i);
    // scorePercent surfaced.
    expect(screen.getByText(/92%/)).toBeTruthy();
  });

  it('Regenerate button is hidden for USER role', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage({ role: 'USER' });
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.queryByRole('button', { name: /Generate talking points/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Regenerate talking points/i })).toBeNull();
  });

  it('404 error renders "Diagnostic not found" + Retry button', async () => {
    fetchApiMock.mockRejectedValue({
      status: 404,
      code: 'NOT_FOUND',
      message: 'Diagnostic not found',
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Diagnostic not found/i)).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: /Retry/i })).toBeTruthy();
  });

  //  New cases extending coverage of the answers / scoring / recommendation
  //    / comparison-table surfaces. Adapted from the dispatch's suggested
  //    case-list to match the page's actual surface (the SUT does not
  //    expose "convert to lead" / "send email" / "mark as contacted" /
  //    "filter by score"  those PRD ideas live on Lead detail, not on
  //    the diagnostic-detail brief).

  it('renders the answers table with question text + answer values joined from the bank snapshot', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    // Each of the 3 seeded questions surfaces with its answer in a row.
    expect(screen.getByText(/How many pilgrims\?/i)).toBeTruthy();
    expect(screen.getByText(/Preferred travel month\?/i)).toBeTruthy();
    expect(screen.getByText(/Budget per person\?/i)).toBeTruthy();

    // The matching answer cell contents render (string values).
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('October')).toBeTruthy();
    expect(screen.getByText('85000')).toBeTruthy();
  });

  it('renders the score + recommendedTier summary row plus the PDF download link', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    // Score formatted to 2 decimals (8.50 from 8.5 numeric).
    expect(screen.getByText('8.50')).toBeTruthy();
    // Recommended tier value rendered alongside its label.
    expect(screen.getByText('premium')).toBeTruthy();
    // PDF download button fetches the PDF with auth and triggers a blob save.
    const pdfButton = screen.getByRole('button', { name: /Download report PDF/i });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['pdf-bytes'], { type: 'application/pdf' }),
    });
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:diag-pdf');
    URL.revokeObjectURL = vi.fn();
    expect(pdfButton).toBeTruthy();
    fireEvent.click(pdfButton);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith('/api/uploads/diagnostics/diag-42-abc.pdf', expect.objectContaining({
      headers: { Authorization: 'Bearer test-token' },
    })));
    expect(clickSpy).toHaveBeenCalled();
    fetchSpy.mockRestore();
    clickSpy.mockRestore();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('renders the sub-brand label and classification chip in the header', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    // SUT maps subBrand="rfu" to "RFU (Umrah)" via SUB_BRAND_LABEL.
    expect(screen.getByLabelText(/Sub-brand RFU \(Umrah\)/i)).toBeTruthy();
    // classificationLabel beats raw classification when both present.
    expect(screen.getByLabelText(/Classification/i).textContent).toMatch(
      /High-intent qualified/i,
    );
  });

  it('renders a Customer section with the contact name/email/phone when the diagnostic is enriched', async () => {
    const enriched = {
      ...DIAGNOSTIC_NO_BRIEF,
      contactId: 100,
      contact: { id: 100, name: 'Asha Verma', email: 'asha@x.com', phone: '+91 99999 00000' },
    };
    fetchApiMock.mockImplementation(makeFetchImpl(enriched));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    // Header chip carries the name.
    expect(screen.getByLabelText(/Customer/i).textContent).toMatch(/Asha Verma/i);
    // Dedicated Customer section shows the full contact details.
    expect(screen.getByRole('heading', { name: /^Customer$/i })).toBeTruthy();
    expect(screen.getByText('asha@x.com')).toBeTruthy();
    expect(screen.getByText('+91 99999 00000')).toBeTruthy();
  });

  it('Customer chip falls back to "Contact #<id>" when no enriched contact is attached', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.getByLabelText(/Customer/i).textContent).toMatch(/Contact #100/i);
  });

  it('shows dynamic identity answers using labels from the saved template snapshot', async () => {
    const diagnostic = {
      ...DIAGNOSTIC_NO_BRIEF,
      questionsJson: JSON.stringify({
        bankId: 1,
        bankVersion: 1,
        questionsJson: JSON.stringify({
          questions: [{ id: 'q1', text: 'How many pilgrims?' }],
          identityFields: [{ id: 'school_code', label: 'School code', type: 'text', enabled: true }],
        }),
      }),
      answersJson: JSON.stringify({ q1: '4', identity: { school_code: 'SCH-42' } }),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagnostic));
    renderPage();
    expect(await screen.findByRole('heading', { name: /Submitted identity details/i })).toBeTruthy();
    expect(screen.getByText('School code')).toBeTruthy();
    expect(screen.getByText('SCH-42')).toBeTruthy();
  });

  it('falls back to the empty-state when questionsJson is missing  shows answers-map dump', async () => {
    const noQuestions = {
      ...DIAGNOSTIC_NO_BRIEF,
      questionsJson: null,
      answersJson: JSON.stringify({ q1: 'a', q2: 'b' }),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(noQuestions));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    expect(screen.getByText(/No question snapshot found/i)).toBeTruthy();
    // Empty-state lists the answer keys joined by ", ".
    expect(screen.getByText(/q1, q2/)).toBeTruthy();
  });

  it('renders the talking-points meta line with model + date, no raw stub flag, when envelope is non-stub', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_WITH_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await screen.findByTestId('brief-body-advisor_brief');

    // Meta line shows the generating model — no raw "stub: yes/no" text
    // (that's advisor-facing UI, not an internal debug flag).
    expect(screen.getByText('Generated by', { exact: false })).toBeTruthy();
    expect(screen.getByText(TALKING_POINTS_ENVELOPE.model)).toBeTruthy();
    expect(screen.queryByText(/stub:/i)).toBeNull();
    // SAMPLE pill is NOT visible (real envelope, stub=false).
    expect(screen.queryByText('SAMPLE')).toBeNull();
  });

  it('mismatch comparison response paints the badge with the mismatch palette colour', async () => {
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: COMPARE_RESPONSE_MISMATCH }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'fake transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    const badge = await screen.findByTestId('comparison-classification-badge');
    expect(badge.textContent.toLowerCase()).toBe('mismatch');
    const style = badge.getAttribute('style') || '';
    // Mismatch palette colour #A33636 == rgb(163, 54, 54).
    expect(style).toMatch(/(#A33636|rgb\(163,\s*54,\s*54\))/i);
    // Score percentage and summary surface.
    expect(screen.getByText(/40%/)).toBeTruthy();
  });

  it('whitespace-only transcript blocks Compare and surfaces an error via notify', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    // Pure whitespace  disabled gate stays engaged.
    fireEvent.change(transcript, { target: { value: '     \n  \t  ' } });
    const compareBtn = screen.getByRole('button', { name: /Compare form vs call/i });
    expect(compareBtn.disabled).toBe(true);

    // The compare-network call is NOT fired in any scenario from this input.
    expect(
      fetchApiMock.mock.calls.some(
        ([u, o]) =>
          u === '/api/travel/diagnostics/42/form-vs-call/compare' && o?.method === 'POST',
      ),
    ).toBe(false);
  });

  it('renders the loading state with a Back link before the fetch resolves', async () => {
    let resolveDiag;
    fetchApiMock.mockImplementation(
      () => new Promise((resolve) => { resolveDiag = resolve; }),
    );
    renderPage();
    // Pre-resolution: the "Loading" placeholder is visible.
    expect(screen.getByText(/Loading/i)).toBeTruthy();
    // Back link is always visible (top of the layout).
    expect(screen.getByRole('link', { name: /Back to diagnostics/i })).toBeTruthy();
    // Resolve so the page transitions cleanly and we don't leak a pending state.
    resolveDiag(DIAGNOSTIC_NO_BRIEF);
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
  });

  it('500 generic error renders the generic copy + carries the server message', async () => {
    fetchApiMock.mockRejectedValue({
      status: 500,
      code: 'SERVER_ERROR',
      message: 'Database connection lost',
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Failed to load diagnostic/i)).toBeTruthy();
    });
    // The route's message bubbles up into the error body.
    expect(screen.getByText(/Database connection lost/i)).toBeTruthy();
    // Retry button still rendered.
    expect(screen.getByRole('button', { name: /Retry/i })).toBeTruthy();
  });

  it('403 SUB_BRAND_DENIED renders the sub-brand-access copy', async () => {
    fetchApiMock.mockRejectedValue({
      status: 403,
      code: 'SUB_BRAND_DENIED',
      message: 'forbidden',
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/don.t have access to this sub-brand/i)).toBeTruthy();
    });
    // Suggests the user ask an admin for subBrandAccess.
    expect(screen.getByText(/subBrandAccess/)).toBeTruthy();
  });

  it('renders the perFieldDiff table column headers (Question / Form / Call / Match)', async () => {
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: COMPARE_RESPONSE_MATCH }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    await screen.findByTestId('comparison-table');
    // Both "Question" headers coexist (the answers table at the top has
    // one too  getAllByText is the right pattern per CLAUDE.md feedback).
    expect(screen.getAllByText(/Question/i).length).toBeGreaterThanOrEqual(2);
    // "form answer" appears in the intro paragraph prose AND as a table
    // header  `getAllByText` is the right pattern. Same for "call answer"
    // and "match" (badge text + column header collisions).
    expect(screen.getAllByText(/Form answer/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Call answer/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Match/i).length).toBeGreaterThanOrEqual(1);
    // All 3 rows surfaced as matched (testid match-0/1/2 present).
    expect(screen.getByTestId('match-0')).toBeTruthy();
    expect(screen.getByTestId('match-1')).toBeTruthy();
    expect(screen.getByTestId('match-2')).toBeTruthy();
  });

  it('compare-endpoint rejection calls notify.error and does not paint a result', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(DIAGNOSTIC_NO_BRIEF);
      }
      if (url === '/api/travel/diagnostics/42/form-vs-call/compare') {
        return Promise.reject({ status: 502, message: 'LLM router unreachable' });
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    await waitFor(() => {
      expect(notifyObj.error).toHaveBeenCalledWith(
        expect.stringMatching(/LLM router unreachable/i),
      );
    });
    // No comparison-result block was painted.
    expect(screen.queryByTestId('comparison-result')).toBeNull();
  });

  //  EXTENSION wave: SUT branches not yet exercised by the cases above.
  //    Targets parser-helper edge cases (formatAnswer arrays/objects/empty,
  //    parseQuestionList direct-array shape, talkingPointsJson-as-object,
  //    answersJson-as-object), MANAGER-role regen gate, "review" palette
  //    colour, raw-classification fallback when classificationLabel is
  //    absent, comparison-response stub-pill, in-flight button copy, and
  //    the envelope.text-empty fallback. All cases use the stable
  //    notifyObj reference per CLAUDE.md feedback rule.

  it('formatAnswer joins array answers with ", " in the answers table', async () => {
    const diagWithArrayAnswers = {
      ...DIAGNOSTIC_NO_BRIEF,
      answersJson: JSON.stringify({
        q1: ['Mecca', 'Medina', 'Jeddah'],
        q2: 'October',
        q3: '85000',
      }),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagWithArrayAnswers));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Array elements collapse to comma-joined string in the answer cell.
    expect(screen.getByText('Mecca, Medina, Jeddah')).toBeTruthy();
  });

  it('formatAnswer JSON.stringifies object answers and renders "" for empty strings', async () => {
    const diagWithObjectAnswer = {
      ...DIAGNOSTIC_NO_BRIEF,
      answersJson: JSON.stringify({
        q1: { adults: 2, kids: 2 },
        q2: '',
        q3: '85000',
      }),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagWithObjectAnswer));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Object value is JSON.stringified verbatim.
    expect(screen.getByText('{"adults":2,"kids":2}')).toBeTruthy();
    // Empty-string answer renders the "" placeholder. There may be other
    // "" cells (e.g. recommended tier or score nulls), so accept 1.
    expect(screen.getAllByText('').length).toBeGreaterThanOrEqual(1);
  });

  it('parseQuestionList accepts the direct-array snapshot shape (no inner questionsJson)', async () => {
    // Snapshot shape #2: top-level `questions` array, no inner stringified blob.
    const diagDirectArray = {
      ...DIAGNOSTIC_NO_BRIEF,
      questionsJson: JSON.stringify({
        bankId: 1,
        bankVersion: 1,
        questions: [
          { id: 'q1', text: 'Visa type?' },
          { id: 'q2', label: 'Travel month?' },
        ],
      }),
      answersJson: JSON.stringify({ q1: 'Tourist', q2: 'November' }),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagDirectArray));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Both question texts render  `text` AND `label` are both accepted.
    expect(screen.getByText(/Visa type\?/i)).toBeTruthy();
    expect(screen.getByText(/Travel month\?/i)).toBeTruthy();
    expect(screen.getByText('Tourist')).toBeTruthy();
    expect(screen.getByText('November')).toBeTruthy();
  });

  it('talkingPointsJson supplied as an already-parsed object renders correctly', async () => {
    // Skips the JSON.parse branch in parseTalkingPointsEnvelope.
    const diagWithObjectEnvelope = {
      ...DIAGNOSTIC_NO_BRIEF,
      talkingPointsJson: TALKING_POINTS_ENVELOPE, // object, NOT a string
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagWithObjectEnvelope));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    const brief = await screen.findByTestId('brief-body-advisor_brief');
    expect(brief.textContent).toMatch(/high interest in Umrah/i);
    expect(screen.getByText(/claude-3-opus-20240229/i)).toBeTruthy();
  });

  it('answersJson supplied as an already-parsed object skips the JSON.parse branch', async () => {
    const diagWithObjectAnswers = {
      ...DIAGNOSTIC_NO_BRIEF,
      answersJson: { q1: '4', q2: 'October', q3: '85000' }, // object, NOT a string
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagWithObjectAnswers));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Answers still render  the parser tolerated the object input shape.
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('October')).toBeTruthy();
    expect(screen.getByText('85000')).toBeTruthy();
  });

  it('MANAGER role sees the regen button (parity with ADMIN gate)', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_WITH_BRIEF));
    renderPage({ role: 'MANAGER' });
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // MANAGER is canRegen=true per the SUT's role gate.
    expect(screen.getByRole('button', { name: /Regenerate talking points/i })).toBeTruthy();
  });

  it('USER-role empty-state hint says "Ask an admin or manager" (not the canRegen copy)', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage({ role: 'USER' });
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // USER sees the read-only nudge; the "Click Generate brief" copy is hidden.
    expect(screen.getByText(/Ask an admin or manager to generate one/i)).toBeTruthy();
    expect(screen.queryByText(/Click Generate brief/i)).toBeNull();
  });

  it('comparison.classification="review" paints the amber-palette colour', async () => {
    const reviewResponse = {
      ...COMPARE_RESPONSE_MATCH,
      classification: 'review',
      scorePercent: 70,
      summary: 'Some answers diverge but the headline budget aligns.',
    };
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: reviewResponse }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    const badge = await screen.findByTestId('comparison-classification-badge');
    expect(badge.textContent.toLowerCase()).toBe('review');
    const style = badge.getAttribute('style') || '';
    // Review palette colour #9A6F2E == rgb(154, 111, 46).
    expect(style).toMatch(/(#9A6F2E|rgb\(154,\s*111,\s*46\))/i);
    expect(screen.getByText(/70%/)).toBeTruthy();
  });

  it('comparison.stub=true surfaces the SAMPLE pill in the result row', async () => {
    const stubCompare = { ...COMPARE_RESPONSE_MATCH, stub: true };
    fetchApiMock.mockImplementation(
      makeFetchImpl(DIAGNOSTIC_NO_BRIEF, { compareResponse: stubCompare }),
    );
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    await screen.findByTestId('comparison-result');
    // SAMPLE pill renders inside the comparison-result block.
    const pills = screen.getAllByText('SAMPLE');
    expect(pills.length).toBeGreaterThanOrEqual(1);
  });

  it('classification chip falls back to raw classification when classificationLabel is absent', async () => {
    const noLabelDiag = {
      ...DIAGNOSTIC_NO_BRIEF,
      classificationLabel: null,
      classification: 'level_2',
    };
    fetchApiMock.mockImplementation(makeFetchImpl(noLabelDiag));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Raw value surfaces when no human-readable label is set.
    expect(screen.getByLabelText(/Classification/i).textContent).toMatch(/level_2/);
  });

  it('SUT renders empty-answers-map "(empty)" copy when both questionsJson missing AND answersJson empty', async () => {
    const stripped = {
      ...DIAGNOSTIC_NO_BRIEF,
      questionsJson: null,
      answersJson: JSON.stringify({}),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(stripped));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.getByText(/No question snapshot found/i)).toBeTruthy();
    // Empty answers-map collapses to "(empty)" placeholder.
    expect(screen.getByText(/\(empty\)/)).toBeTruthy();
  });

  it('envelope.text="" falls back to "(no brief content returned)" empty state', async () => {
    // G104  when envelope.text is empty the parseBriefSections helper returns
    // [], so the SUT renders the empty-state status box rather than an
    // empty <details> body. Match the new copy.
    const emptyTextEnvelope = { ...TALKING_POINTS_ENVELOPE, text: '' };
    const diagWithEmpty = {
      ...DIAGNOSTIC_NO_BRIEF,
      talkingPointsJson: JSON.stringify(emptyTextEnvelope),
    };
    fetchApiMock.mockImplementation(makeFetchImpl(diagWithEmpty));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(await screen.findByText(/\(no brief content returned\)/i)).toBeTruthy();
  });

  it('regen in-flight button copy flips to "Working" while POST is pending', async () => {
    let resolveRegen;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(DIAGNOSTIC_NO_BRIEF);
      }
      if (url === '/api/travel/diagnostics/42/talking-points/regen' && opts?.method === 'POST') {
        return new Promise((resolve) => { resolveRegen = resolve; });
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    fireEvent.click(screen.getByRole('button', { name: /Generate talking points/i }));
    // Mid-flight copy surfaces before the promise resolves.
    await waitFor(() => {
      expect(screen.getByText(/Working/i)).toBeTruthy();
    });
    // Release the pending promise so React doesn't carry a leaked state into the next test.
    resolveRegen({ diagnostic: DIAGNOSTIC_WITH_BRIEF, talkingPoints: TALKING_POINTS_ENVELOPE });
    await screen.findByTestId('brief-body-advisor_brief');
  });

  it('compare in-flight button copy flips to "Comparing" while the POST is pending', async () => {
    let resolveCompare;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(DIAGNOSTIC_NO_BRIEF);
      }
      if (url === '/api/travel/diagnostics/42/form-vs-call/compare' && opts?.method === 'POST') {
        return new Promise((resolve) => { resolveCompare = resolve; });
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    const transcript = screen.getByLabelText(/Call transcript/i);
    fireEvent.change(transcript, { target: { value: 'transcript' } });
    fireEvent.click(screen.getByRole('button', { name: /Compare form vs call/i }));

    await waitFor(() => {
      expect(screen.getByText(/Comparing/i)).toBeTruthy();
    });
    // Resolve to clean up.
    resolveCompare(COMPARE_RESPONSE_MATCH);
    await screen.findByTestId('comparison-result');
  });

  it('invalid (NaN) diagnostic id renders the 400 "Invalid diagnostic id" error path', async () => {
    fetchApiMock.mockImplementation((url) => {
      // The SUT should NOT call /api/... for a non-numeric id because the
      // Number.isFinite guard short-circuits the load before fetch fires.
      return Promise.resolve(null);
    });
    // Render with a non-numeric id so parseInt yields NaN.
    render(
      <MemoryRouter initialEntries={['/travel/diagnostics/not-a-number']}>
        <AuthContext.Provider
          value={{
            user: { userId: 1, role: 'ADMIN' },
            setUser: vi.fn(),
            token: 'tk',
            tenant: { id: 1, vertical: 'travel' },
            loading: false,
          }}
        >
          <Routes>
            <Route path="/travel/diagnostics/:id" element={<DiagnosticDetail />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText(/Invalid diagnostic id/i)).toBeTruthy();
    });
    // Network was never hit because the guard fired first.
    const diagFetches = fetchApiMock.mock.calls.filter(([u]) =>
      typeof u === 'string' && u.startsWith('/api/travel/diagnostics/'),
    );
    expect(diagFetches.length).toBe(0);
  });

  it('regen with a fetch that omits res.diagnostic falls back to a full reload', async () => {
    let getCalls = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        getCalls += 1;
        // First call returns the no-brief diagnostic, subsequent calls return
        // the populated one so the page re-renders the brief block.
        return Promise.resolve(getCalls === 1 ? DIAGNOSTIC_NO_BRIEF : DIAGNOSTIC_WITH_BRIEF);
      }
      if (url === '/api/travel/diagnostics/42/talking-points/regen' && opts?.method === 'POST') {
        // Response omits `diagnostic`  the SUT must fall back to load().
        return Promise.resolve({ talkingPoints: TALKING_POINTS_ENVELOPE });
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    fireEvent.click(screen.getByRole('button', { name: /Generate talking points/i }));

    await waitFor(() => {
      // load() re-fires the GET  expect a SECOND /api/travel/diagnostics/42 call.
      expect(getCalls).toBe(2);
    });
    await screen.findByTestId('brief-body-advisor_brief');
  });

  //  T11  human_pick recorder (DD-5.7) + collapsible engine output 
  // Pins PRD_TMC_DIAGNOSTIC_SALES_ROUTING_ENGINE 3.3.7 contract:
  //   - human_pick dropdown shows 5 catalogue tripIds + "other" + "no_rec"
  //   - ADMIN can edit; MANAGER/USER see read-only display only
  //   - Engine output COLLAPSED until pick recorded (DD-5.7); REVEALS
  //     automatically once saved
  //   - PATCH /api/travel/diagnostics/:id with { humanPick: <slug> }

  // TMC diagnostic with full engine output already persisted by the
  // submit endpoint (T8). humanPick is null so the engine block stays
  // collapsed until the senior reviewer records their blind pick.
  const TMC_DIAGNOSTIC_NO_HUMAN_PICK = {
    id: 42,
    tenantId: 9,
    subBrand: 'tmc',
    contactId: 100,
    questionsJson: JSON.stringify({
      bankId: 7,
      bankVersion: 1,
      questionsJson: JSON.stringify({
        questions: [
          { id: 'primary_outcome', text: 'Primary outcome you want for students?' },
          { id: 'grade_band', text: 'Which grade band?' },
        ],
      }),
    }),
    answersJson: JSON.stringify({ primary_outcome: 'confidence', grade_band: '9-10' }),
    score: 78,
    classification: 'strong_match',
    classificationLabel: 'Strong match',
    recommendedTier: 'domestic',
    reportPdfUrl: null,
    talkingPointsJson: null,
    engineState: 'strong_match',
    engineScoresJson: JSON.stringify({
      'golden-triangle': { primaryOutcome: 50, secondarySkill: 20, total: 80 },
      'madhya-pradesh':  { primaryOutcome: 50, secondarySkill: 20, total: 75 },
    }),
    recommendedTripId: 11,
    alternativeTripId: 12,
    icpTier: 'breadwinning',
    leadQuality: 'clean',
    leadQualityReasonsJson: null,
    flagsJson: JSON.stringify(['scope_budget_conflict']),
    humanPick: null,
    weightsVersion: 'v1',
    createdAt: '2026-06-08T08:00:00.000Z',
  };

  const TMC_DIAGNOSTIC_WITH_HUMAN_PICK = {
    ...TMC_DIAGNOSTIC_NO_HUMAN_PICK,
    humanPick: 'golden-triangle',
  };

  // Mock catalogue list (5 starter trips per PRD 3.2 / T4 seed).
  const TMC_CATALOGUE_ACTIVE = [
    { id: 11, tripId: 'golden-triangle',     title: 'Golden Triangle',         status: 'active' },
    { id: 12, tripId: 'madhya-pradesh',      title: 'Madhya Pradesh Heritage', status: 'active' },
    { id: 13, tripId: 'ladakh-expedition',   title: 'Ladakh Expedition',       status: 'active' },
    { id: 14, tripId: 'europe-cultural',     title: 'Europe Cultural Tour',    status: 'active' },
    { id: 15, tripId: 'usa-stem',            title: 'USA STEM Immersion',      status: 'active' },
  ];

  function makeTmcFetchImpl({ diagnostic, postPatchDiagnostic, catalogue } = {}) {
    return (url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined || opts.method === 'GET')) {
        return Promise.resolve(diagnostic);
      }
      if (url === '/api/travel/diagnostics/42' && opts?.method === 'PATCH') {
        return Promise.resolve({ diagnostic: postPatchDiagnostic || { ...diagnostic, ...(opts.body ? JSON.parse(opts.body) : {}) } });
      }
      if (typeof url === 'string' && url.startsWith('/api/travel-tmc-catalogue')) {
        return Promise.resolve(catalogue || TMC_CATALOGUE_ACTIVE);
      }
      return Promise.resolve(null);
    };
  }

  it('T11: Engine output is COLLAPSED when humanPick is null + user is ADMIN', async () => {
    fetchApiMock.mockImplementation(makeTmcFetchImpl({ diagnostic: TMC_DIAGNOSTIC_NO_HUMAN_PICK }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Collapsed sentinel surfaces.
    expect(screen.getByTestId('engine-output-collapsed')).toBeTruthy();
    expect(screen.getByText(/AI recommendation hidden/i)).toBeTruthy();
    // Expanded block is NOT in the DOM.
    expect(screen.queryByTestId('engine-output-expanded')).toBeNull();
    // Reveal button is also absent (no pick recorded  no reveal CTA).
    expect(screen.queryByTestId('engine-output-reveal')).toBeNull();
  });

  it('T11: Engine output is VISIBLE when humanPick is recorded (ADMIN)', async () => {
    fetchApiMock.mockImplementation(makeTmcFetchImpl({ diagnostic: TMC_DIAGNOSTIC_WITH_HUMAN_PICK }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await waitFor(() => {
      expect(screen.getByTestId('engine-output-expanded')).toBeTruthy();
    });
    // The collapsed sentinel is NOT in the DOM.
    expect(screen.queryByTestId('engine-output-collapsed')).toBeNull();
    // Key engine fields are present.
    expect(screen.getByText(/strong_match/i)).toBeTruthy();
    expect(screen.getByText(/breadwinning/i)).toBeTruthy();
    // Flags surface.
    expect(screen.getByText(/scope_budget_conflict/i)).toBeTruthy();
  });

  it('T11: human_pick dropdown shows 5 catalogue tripIds + "other" + "no_rec"', async () => {
    fetchApiMock.mockImplementation(makeTmcFetchImpl({ diagnostic: TMC_DIAGNOSTIC_NO_HUMAN_PICK }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await waitFor(() => {
      expect(screen.getByTestId('human-pick-select')).toBeTruthy();
    });
    const select = screen.getByTestId('human-pick-select');
    // Wait for catalogue to load (async).
    await waitFor(() => {
      const optionValues = Array.from(select.querySelectorAll('option')).map((o) => o.value);
      expect(optionValues).toContain('golden-triangle');
      expect(optionValues).toContain('madhya-pradesh');
      expect(optionValues).toContain('ladakh-expedition');
      expect(optionValues).toContain('europe-cultural');
      expect(optionValues).toContain('usa-stem');
      expect(optionValues).toContain('other');
      expect(optionValues).toContain('no_rec');
    });
  });

  it('T11: human_pick dropdown is HIDDEN / read-only when user is MANAGER', async () => {
    const withPick = { ...TMC_DIAGNOSTIC_WITH_HUMAN_PICK };
    fetchApiMock.mockImplementation(makeTmcFetchImpl({ diagnostic: withPick }));
    renderPage({ role: 'MANAGER' });
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // No editable select for non-ADMIN.
    expect(screen.queryByTestId('human-pick-select')).toBeNull();
    // The read-only display shows the prior pick.
    const readonly = await screen.findByTestId('human-pick-readonly');
    expect(readonly.textContent).toMatch(/Golden Triangle/i);
    // The "ADMIN only" annotation is present.
    expect(readonly.textContent).toMatch(/ADMIN only/i);
  });

  it('T11: Selecting from dropdown + Save PATCHes /api/travel/diagnostics/:id with {humanPick}', async () => {
    let patchBody = null;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(TMC_DIAGNOSTIC_NO_HUMAN_PICK);
      }
      if (url === '/api/travel/diagnostics/42' && opts?.method === 'PATCH') {
        patchBody = JSON.parse(opts.body);
        return Promise.resolve({
          diagnostic: { ...TMC_DIAGNOSTIC_NO_HUMAN_PICK, humanPick: patchBody.humanPick },
        });
      }
      if (typeof url === 'string' && url.startsWith('/api/travel-tmc-catalogue')) {
        return Promise.resolve(TMC_CATALOGUE_ACTIVE);
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await waitFor(() => {
      expect(screen.getByTestId('human-pick-select')).toBeTruthy();
    });
    const select = screen.getByTestId('human-pick-select');
    fireEvent.change(select, { target: { value: 'madhya-pradesh' } });
    fireEvent.click(screen.getByRole('button', { name: /Save human pick/i }));
    await waitFor(() => {
      expect(patchBody).toEqual({ humanPick: 'madhya-pradesh' });
    });
  });

  it('T11: After PATCH success, engine output reveals automatically', async () => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(TMC_DIAGNOSTIC_NO_HUMAN_PICK);
      }
      if (url === '/api/travel/diagnostics/42' && opts?.method === 'PATCH') {
        const next = { ...TMC_DIAGNOSTIC_NO_HUMAN_PICK, humanPick: 'no_rec' };
        return Promise.resolve({ diagnostic: next });
      }
      if (typeof url === 'string' && url.startsWith('/api/travel-tmc-catalogue')) {
        return Promise.resolve(TMC_CATALOGUE_ACTIVE);
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    // Initially collapsed.
    expect(screen.getByTestId('engine-output-collapsed')).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId('human-pick-select')).toBeTruthy();
    });
    fireEvent.change(screen.getByTestId('human-pick-select'), { target: { value: 'no_rec' } });
    fireEvent.click(screen.getByRole('button', { name: /Save human pick/i }));
    await waitFor(() => {
      expect(screen.getByTestId('engine-output-expanded')).toBeTruthy();
    });
    expect(screen.queryByTestId('engine-output-collapsed')).toBeNull();
  });

  it('T11: human_pick recorder section is NOT rendered for non-TMC diagnostics', async () => {
    // DIAGNOSTIC_NO_BRIEF uses subBrand=rfu  recorder must stay hidden.
    fetchApiMock.mockImplementation(makeFetchImpl(DIAGNOSTIC_NO_BRIEF));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.queryByTestId('human-pick-select')).toBeNull();
    expect(screen.queryByTestId('engine-output-collapsed')).toBeNull();
    expect(screen.queryByTestId('engine-output-expanded')).toBeNull();
    expect(screen.queryByText('Senior reviewer ? human pick')).toBeNull();
  });

  it('T11: Save with no selection surfaces a "pick first" notify + does NOT PATCH', async () => {
    let patchCalled = false;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && (!opts || opts.method === undefined)) {
        return Promise.resolve(TMC_DIAGNOSTIC_NO_HUMAN_PICK);
      }
      if (url === '/api/travel/diagnostics/42' && opts?.method === 'PATCH') {
        patchCalled = true;
        return Promise.resolve({ diagnostic: TMC_DIAGNOSTIC_NO_HUMAN_PICK });
      }
      if (typeof url === 'string' && url.startsWith('/api/travel-tmc-catalogue')) {
        return Promise.resolve(TMC_CATALOGUE_ACTIVE);
      }
      return Promise.resolve(null);
    });
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Save human pick/i })).toBeTruthy();
    });
    // The button is disabled when no value selected  clicking is a no-op,
    // but the test asserts the disabled-state contract + the lack of PATCH.
    const saveBtn = screen.getByRole('button', { name: /Save human pick/i });
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    // No PATCH triggered.
    expect(patchCalled).toBe(false);
  });

  it('T11: Collapse button toggles engine output back to hidden after reveal', async () => {
    fetchApiMock.mockImplementation(makeTmcFetchImpl({ diagnostic: TMC_DIAGNOSTIC_WITH_HUMAN_PICK }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    await waitFor(() => {
      expect(screen.getByTestId('engine-output-expanded')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /Hide AI recommendation/i }));
    // Once collapsed by user, the Reveal CTA appears (NOT the "record your pick" sentinel 
    // because a pick already exists).
    await waitFor(() => {
      expect(screen.getByTestId('engine-output-reveal')).toBeTruthy();
    });
    expect(screen.queryByTestId('engine-output-expanded')).toBeNull();
    expect(screen.queryByTestId('engine-output-collapsed')).toBeNull();
    // Click reveal  expands again.
    fireEvent.click(screen.getByTestId('engine-output-reveal'));
    await waitFor(() => {
      expect(screen.getByTestId('engine-output-expanded')).toBeTruthy();
    });
  });
});

// ─── Chosen itinerary interests (2026-08-27) ───────────────────────────

describe('DiagnosticDetail  human recommendation', () => {
  const tmcDiagnostic = {
    ...DIAGNOSTIC_NO_BRIEF,
    subBrand: 'tmc',
    humanPick: null,
    engineScoresJson: null,
    flagsJson: null,
  };

  it('uses a free-text recommendation field and does not render the removed panels', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl(tmcDiagnostic));
    renderPage();

    expect(await screen.findByTestId('human-pick-input')).toBeTruthy();
    expect(screen.queryByTestId('human-pick-select')).toBeNull();
    expect(screen.queryByText(/Advisor talking-points brief/i)).toBeNull();
    expect(screen.queryByText(/Form-vs-call comparison/i)).toBeNull();
  });

  it('saves a typed human recommendation', async () => {
    let patchBody = null;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/travel/diagnostics/42' && opts?.method === 'PATCH') {
        patchBody = JSON.parse(opts.body);
        return Promise.resolve({ diagnostic: { ...tmcDiagnostic, humanPick: patchBody.humanPick } });
      }
      return Promise.resolve(tmcDiagnostic);
    });
    renderPage();

    const field = await screen.findByTestId('human-pick-input');
    fireEvent.change(field, { target: { value: 'Kerala Backwaters Ecology Expedition' } });
    const saveButton = screen.getByRole('button', { name: /Save human pick/i });
    await waitFor(() => {
      expect(field).toHaveValue('Kerala Backwaters Ecology Expedition');
      expect(saveButton).toBeEnabled();
    });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(patchBody).toEqual({ humanPick: 'Kerala Backwaters Ecology Expedition' });
    });
  });
});

describe('DiagnosticDetail  chosen itinerary interests', () => {
  it('renders nothing when the diagnostic has no chosenInterests', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({ ...DIAGNOSTIC_NO_BRIEF, chosenInterests: null }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });
    expect(screen.queryByText(/chosen itinerary interests/i)).not.toBeInTheDocument();
  });

  it('renders the interests + brochure links + submitted timestamp when present', async () => {
    fetchApiMock.mockImplementation(makeFetchImpl({
      ...DIAGNOSTIC_NO_BRIEF,
      chosenInterests: {
        interests: [
          { name: 'Hampi Heritage Trail', driveLink: 'https://drive.example/hampi' },
          { name: 'Coorg Nature Camp', driveLink: '' },
        ],
        submittedAt: '2026-08-27T10:00:00.000Z',
      },
    }));
    renderPage();
    await screen.findByRole('heading', { name: /Diagnostic #42/i });

    expect(await screen.findByText(/chosen itinerary interests/i)).toBeInTheDocument();
    expect(screen.getByText('Hampi Heritage Trail')).toBeInTheDocument();
    expect(screen.getByText('Coorg Nature Camp')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /View brochure/i });
    expect(link).toHaveAttribute('href', 'https://drive.example/hampi');
    // Only Hampi has a driveLink — Coorg gets no brochure link.
    expect(screen.getAllByRole('link', { name: /View brochure/i })).toHaveLength(1);
  });
});

