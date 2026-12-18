// Use the shared contexts without importing the application's route tree.
vi.mock('../App', () => import('../appContexts'));

import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { Profiler, StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import postcss from 'postcss';

import { beforeEach, describe, expect, test, vi } from 'vitest';



import { AuthContext } from '../App';

import WebForms from '../pages/WebForms';
import { confirmActiveFormExit } from '../utils/formNavigationGuard';



const fetchApiMock = vi.fn();

vi.mock('../utils/api', () => ({

  fetchApi: (...args) => fetchApiMock(...args),

}));



const notifyError = vi.fn();

const notifySuccess = vi.fn();

const notifyInfo = vi.fn();

const notifyConfirm = vi.fn(() => Promise.resolve(true));

vi.mock('../utils/notify', () => ({

  useNotify: () => ({

    error: notifyError,

    success: notifySuccess,

    info: notifyInfo,

    confirm: notifyConfirm,

  }),

}));



const FORM_FIXTURE = {

  id: 101,

  name: 'Brand intake',

  slug: 'brand-intake',

  description: 'Capture leads from the widget',

  isActive: true,

  fields: [

    {

      id: 'field-1',

      sourceKind: 'contact',

      sourceKey: 'name',

      fieldType: 'text',

      label: 'Name',

      placeholder: 'Your name',

      helpText: '',

      required: true,

      hidden: false,

      options: [],

      width: 'full',

    },

  ],

  style: {

    fontFamily: 'Inter, system-ui, sans-serif',

    backgroundColor: '#EBEFF3',

    formColor: '#FFFFFF',

    titleColor: '#000000',

    textColor: '#111827',

    fieldLabelColor: '#666666',

    buttonColor: '#12344D',

    accentColor: '#12344D',

    logoUrl: '',

  },

  settings: {

    autoSaveEnabled: true,

    submitButtonLabel: 'Submit',

    successMessage: 'Thanks',

    afterSubmitAction: 'message',

    redirectUrl: '',

    notificationEnabled: true,

    notificationEmail: 'owner@example.com',

    optInEnabled: true,

    optInText: 'I agree to receive communication on newsletters, promotional content, offers and events.',

    optInLinkText: 'privacy policy',

    optInLinkUrl: 'https://example.com/privacy',

    createDeal: false,

  },

  submissionCount: 3,

  createdAt: '2026-11-24T10:00:00.000Z',

};



function installFetchMock(form = FORM_FIXTURE, leadFields = [
  { id: 1, fieldKey: 'submit_source', label: 'Submit source', fieldType: 'text', options: null, placeholder: 'contact-us' },
  { id: 2, fieldKey: 'keyword', label: 'Keyword', fieldType: 'text', options: null, placeholder: 'campaign keyword' },
]) {

  fetchApiMock.mockImplementation((url, opts) => {

    const method = opts?.method || 'GET';

    if (url === '/api/forms' && method === 'GET') {

      return Promise.resolve([form]);

    }

    if (url === '/api/lead-custom-fields' && method === 'GET') {
      return Promise.resolve(leadFields);

    }

    if (url === `/api/forms/${form.id}` && method === 'PUT') {

      const body = JSON.parse(opts?.body || '{}');

      return Promise.resolve({

        ...form,

        ...body,

        fields: Array.isArray(body.fields) ? body.fields : form.fields,

        style: body.style || form.style,

        settings: body.settings || form.settings,

      });

    }

    if (url === `/api/forms/${form.id}` && method === 'DELETE') {

      return Promise.resolve({ success: true });

    }

    if (url === '/api/forms' && method === 'POST') {

      const body = JSON.parse(opts?.body || '{}');

      return Promise.resolve({

        ...form,

        ...body,

        id: 202,

        slug: 'new-widget',

        name: body.name || 'New widget',

        submissionCount: 0,

      });

    }

    return Promise.resolve(null);

  });

}

function holdFormUpdates() {
  const regularFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/101' && opts?.method === 'PUT') {
      return new Promise((_resolve, reject) => {
        opts.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
      });
    }
    return regularFetch(url, opts);
  });
}



function renderPage(form = FORM_FIXTURE, leadFields, authValue = { user: { id: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }, configureFetch) {

  installFetchMock(form, leadFields);
  configureFetch?.(fetchApiMock.getMockImplementation());

  return render(

    <AuthContext.Provider value={authValue}>

      <WebForms />

    </AuthContext.Provider>,

  );

}

function renderTravelPage(form = FORM_FIXTURE) {
  fetchApiMock.mockImplementation((url, opts) => {
    const method = opts?.method || 'GET';
    if (url === '/api/forms?scope=travel' && method === 'GET') return Promise.resolve([{ ...form, scope: 'travel' }]);
    if (url === '/api/forms/logo-upload?scope=travel' && method === 'POST') {
      return Promise.resolve({ url: 'https://objectstorage.example.com/travel-logo.png', storage: 'ocs' });
    }
    return Promise.resolve(null);
  });
  return render(
    <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'travel' } }}>
      <WebForms scope="travel" />
    </AuthContext.Provider>,
  );
}

function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <a href="/dashboard">Leave Web Forms</a>
      <button type="button" onClick={() => navigate(-1)}>Browser back</button>
      <button type="button" onClick={() => navigate(1)}>Browser forward</button>
      <span data-testid="navigation-probe-path">{location.pathname}{location.search}</span>
    </>
  );
}

function renderRoutedPage(form = FORM_FIXTURE) {
  installFetchMock(form);
  return render(
    <MemoryRouter initialEntries={['/forms']}>
      <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}>
        <WebForms />
        <NavigationProbe />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
}

test('contact notification channel controls are limited to Generic web forms', async () => {
  renderTravelPage();
  await openBuilder();

  fireEvent.click(screen.getByRole('button', { name: /Settings/i }));

  expect(screen.queryByText(/Send an automatic message to all leads/i)).toBeNull();
  expect(screen.queryByText(/Send WhatsApp automatically to all leads/i)).toBeNull();
});



async function openBuilder(formName = 'Brand intake') {
  const title = await screen.findByText(formName);
  const card = title.closest('.wf-library-card');
  expect(card).not.toBeNull();
  fireEvent.click(within(card).getByRole('button', { name: /Open builder/i }));
  await screen.findAllByDisplayValue(formName);
}

test('browser Back returns from a form builder to the forms list', async () => {
  renderRoutedPage();
  await openBuilder();
  expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/forms?form=101');

  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'All web forms' })).toBeInTheDocument());
  expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/forms');
  expect(screen.queryByRole('button', { name: 'Back to all forms' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Back to all forms' })).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'Back to all forms' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'All web forms' })).toBeInTheDocument());
  expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/forms');
});

beforeEach(() => {

  vi.useRealTimers();

  fetchApiMock.mockReset();

  window.sessionStorage.clear();

  notifyError.mockReset();

  notifySuccess.mockReset();

  notifyInfo.mockReset();

  notifyConfirm.mockReset();

  notifyConfirm.mockResolvedValue(true);

  installFetchMock();

});



describe('WebForms builder page', () => {
  test('shows the Web Forms description from an info icon in library and builder modes', async () => {
    renderPage();

    const description = 'Build forms that pull from contact fields, lead custom fields, or custom inputs, then share a public URL or iframe embed snippet.';
    const libraryInfo = await screen.findByRole('button', { name: 'About Web Forms' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.queryByText(description)).not.toBeInTheDocument();

    fireEvent.mouseEnter(libraryInfo);
    expect(screen.getByRole('tooltip')).toHaveTextContent(description);
    fireEvent.mouseLeave(libraryInfo);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    await openBuilder();
    const builderInfo = screen.getByRole('button', { name: 'About Web Forms' });
    fireEvent.focus(builderInfo);
    expect(screen.getByRole('tooltip')).toHaveTextContent(description);
    fireEvent.blur(builderInfo);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  test('shows the form creation date and time on its library card', async () => {
    renderPage(FORM_FIXTURE, undefined, {
      user: { id: 1, role: 'ADMIN' },
      tenant: { id: 14, vertical: 'generic', timezone: 'Asia/Kolkata' },
    });

    const title = await screen.findByText('Brand intake');
    const card = title.closest('.wf-library-card');

    expect(within(card).getByText('Created 24 Nov 2026, 3:30 PM')).toBeInTheDocument();
  });

  test('opens a clean form without starting a save request', async () => {
    renderPage();
    await openBuilder();

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    expect(screen.queryByText('Saving…', { selector: 'span' })).not.toBeInTheDocument();
  });

  test('uses normal page scrolling without trapping mouse-wheel gestures in an inner pane', async () => {
    renderPage();
    await openBuilder();

    const builder = document.querySelector('.web-form-builder');
    const builderHeader = builder.querySelector('.wf-page-header > header');
    const builderActions = builderHeader.querySelector('.wf-page-actions');
    expect(window.getComputedStyle(builder.querySelector('.wf-page-header')).display).toBe('grid');
    expect(window.getComputedStyle(builderHeader).display).toBe('grid');
    expect(window.getComputedStyle(builderActions).display).toBe('flex');
    expect(window.getComputedStyle(builderActions).justifyContent).toBe('flex-end');
    expect(window.getComputedStyle(builderActions).gap).toBe('12px');
    expect(window.getComputedStyle(builder).overflowX).toBe('clip');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-shell')).overflowX).toBe('visible');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-shell')).overflowY).toBe('visible');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-content-scroll')).position).toBe('static');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-content-scroll')).overflowX).toBe('visible');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-content-scroll')).overflowY).toBe('visible');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-content-scroll')).overscrollBehavior).toBe('contain');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-content-scroll')).touchAction).toBe('pan-y');
    expect(window.getComputedStyle(builder.querySelector('.wf-step-rail')).position).toBe('sticky');
    expect(window.getComputedStyle(builder.querySelector('.wf-step-rail')).display).toBe('grid');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-title-sticky')).position).toBe('static');
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-title-sticky')).backgroundColor).toBe('rgb(255, 255, 255)');
    expect(window.getComputedStyle(builder.querySelector('.wf-step-rail')).backgroundColor).toBe('rgb(255, 255, 255)');
    expect(builder.querySelector('.wf-builder-scroll-rail')).toBeInTheDocument();
    expect(builder.querySelector('.wf-builder-scroll-thumb')).toBeInTheDocument();
    expect(window.getComputedStyle(builder.querySelector('.wf-builder-scroll-rail')).display).toBe('none');
    expect(builder.querySelector('.wf-share-bar').parentElement).toHaveClass('wf-builder-workspace');
  });

  test.each(['page', 'container', 'preview'])('dismisses live preview autofill on %s scroll without changing its value', async (surface) => {
    const view = renderPage({ ...FORM_FIXTURE, scope: 'generic' });
    await openBuilder();
    const frame = screen.getByTitle('Web form live preview');
    const previewDocument = frame.contentDocument;
    previewDocument.open();
    previewDocument.write('<html><body><input value="Priya Sharma"></body></html>');
    previewDocument.close();
    fireEvent.load(frame);
    const input = previewDocument.querySelector('input');
    input.focus();
    expect(previewDocument.activeElement).toBe(input);
    const blur = vi.spyOn(input, 'blur');
    const target = surface === 'preview' ? frame.contentWindow : surface === 'container' ? document.querySelector('.wf-builder-content-scroll') : window;
    fireEvent.scroll(target);
    expect(blur).toHaveBeenCalledTimes(1);
    expect(previewDocument.activeElement).not.toBe(input);
    expect(input.value).toBe('Priya Sharma');
    const editorField = screen.getAllByDisplayValue('Brand intake')[0];
    editorField.focus();
    fireEvent.scroll(window);
    expect(document.activeElement).toBe(editorField);
    view.unmount();
    fireEvent.scroll(window);
    expect(blur).toHaveBeenCalledTimes(1);
  });

  test.each(['wellness', 'travel'])('preserves preview focus during scrolling outside Generic CRM (%s)', async (vertical) => {
    if (vertical === 'travel') renderTravelPage();
    else renderPage({ ...FORM_FIXTURE, scope: 'generic' }, undefined, { user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical } });
    await openBuilder();
    const frame = screen.getByTitle('Web form live preview');
    const previewDocument = frame.contentDocument;
    previewDocument.open();
    previewDocument.write('<html><body><input value="Priya Sharma"></body></html>');
    previewDocument.close();
    fireEvent.load(frame);
    const input = previewDocument.querySelector('input');
    input.focus();
    fireEvent.scroll(window);
    expect(previewDocument.activeElement).toBe(input);
  });

  test('keeps the step rail beside the editor on laptop screens and stacks it only on phones', async () => {
    renderPage();
    await openBuilder();

    const componentCss = Array.from(document.querySelectorAll('style'))
      .map((style) => style.textContent)
      .join('\n');
    const layoutCss = componentCss.slice(
      componentCss.indexOf('/* Builder uses the page\'s normal scrollbar.'),
      componentCss.indexOf('.wf-autosave-toggle'),
    );
    const cssRoot = postcss.parse(layoutCss);
    const builderGridColumnsByMedia = new Map();

    cssRoot.walkAtRules('media', (atRule) => {
      atRule.walkRules('.wf-builder-grid', (rule) => {
        const columns = rule.nodes.find((node) => node.type === 'decl' && node.prop === 'grid-template-columns');
        if (columns) builderGridColumnsByMedia.set(atRule.params.replace(/\s+/g, ' ').trim(), columns.value);
      });
    });

    expect(componentCss).toMatch(
      /\.wf-builder-grid\s*\{[^}]*grid-template-columns:\s*minmax\(240px,\s*260px\)\s+minmax\(0,\s*1fr\)\s*!important/s,
    );
    expect(builderGridColumnsByMedia.get('(max-width: 1400px)')).toBeUndefined();
    expect(builderGridColumnsByMedia.get('(max-width: 760px)')).toBe('minmax(0, 1fr)');
    expect(componentCss).toMatch(
      /@media\s*\(max-width:\s*760px\)[\s\S]*?\.wf-step-rail\s*\{[^}]*position:\s*static\s*!important/s,
    );
  });

  test('does not copy or restore another account draft when identity changes in the same tab', async () => {
    const view = renderPage();
    await openBuilder();
    holdFormUpdates();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'First account draft' } });
    const firstKey = 'globuscrm:web-form-draft:generic:14:1';
    await waitFor(() => expect(window.sessionStorage.getItem(firstKey)).toContain('First account draft'));
    view.rerender(<AuthContext.Provider value={{ user: { id: 2, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
    await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url]) => url === '/api/forms').length).toBeGreaterThan(1));
    expect(screen.queryByDisplayValue('First account draft')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('globuscrm:web-form-draft:generic:14:2')).toBeNull();
    expect(window.sessionStorage.getItem(firstKey)).toContain('First account draft');
  });

  test('does not persist drafts under a shared unknown identity key', async () => {
    renderPage(FORM_FIXTURE, undefined, { user: { role: 'ADMIN' }, tenant: { vertical: 'generic' } });
    await openBuilder();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Unresolved draft' } });
    await waitFor(() => expect(screen.getByDisplayValue('Unresolved draft')).toBeInTheDocument());
    expect(window.sessionStorage.length).toBe(0);
  });

  test('supports the legacy userId identity without sharing across tenants', async () => {
    const view = renderPage(FORM_FIXTURE, undefined, { user: { userId: 9, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } });
    await openBuilder();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Tenant fourteen draft' } });
    await waitFor(() => expect(window.sessionStorage.getItem('globuscrm:web-form-draft:generic:14:9')).toContain('Tenant fourteen draft'));
    view.rerender(<AuthContext.Provider value={{ user: { userId: 9, role: 'ADMIN' }, tenant: { id: 15, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
    await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url]) => url === '/api/forms').length).toBeGreaterThan(1));
    expect(screen.queryByDisplayValue('Tenant fourteen draft')).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem('globuscrm:web-form-draft:generic:15:9')).toBeNull();
  });

  test('pins the selected landing-page form first without reordering the other forms', async () => {
    const firstForm = { ...FORM_FIXTURE, id: 201, name: 'First form', slug: 'first-form' };
    const landingForm = { ...FORM_FIXTURE, id: 202, name: 'Landing form', slug: 'landing-form' };
    const thirdForm = { ...FORM_FIXTURE, id: 203, name: 'Third form', slug: 'third-form' };

    fetchApiMock.mockImplementation((url, opts) => {
      const method = opts?.method || 'GET';
      if (url === '/api/forms' && method === 'GET') {
        return Promise.resolve([firstForm, landingForm, thirdForm]);
      }
      if (url === '/api/lead-custom-fields' && method === 'GET') return Promise.resolve([]);
      if (url === '/api/landing-form-config/access') return Promise.resolve({ canManage: true });
      if (url === '/api/landing-form-config/mine') return Promise.resolve({ webFormId: landingForm.id });
      return Promise.resolve(null);
    });

    const { container } = render(
      <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { vertical: 'generic' } }}>
        <WebForms />
      </AuthContext.Provider>,
    );

    await screen.findByText('Landing form');
    await waitFor(() => {
      const cardNames = Array.from(container.querySelectorAll('.wf-library-card h4'))
        .map((heading) => heading.textContent);
      expect(cardNames).toEqual(['Landing form', 'First form', 'Third form']);
    });
  });

  test('persists Generic multi-page definitions and field assignment', async () => {
    renderPage({ ...FORM_FIXTURE, scope: 'generic' });
    await openBuilder();

    for (const title of ['Contact details', 'Requirements']) {
      fireEvent.click(screen.getByRole('button', { name: /Add page/i }));
      const dialog = screen.getByRole('dialog', { name: /Add form page/i });
      fireEvent.change(dialog.querySelector('input[placeholder="Enter page title"]'), { target: { value: title } });
      fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((button) => button.textContent === 'Add page'));
    }

    const stepSelect = screen.getByText('Form step').closest('label').querySelector('select');
    fireEvent.change(stepSelect, { target: { value: stepSelect.options[1].value } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));

    await waitFor(() => {
      const update = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
      expect(update).toBeTruthy();
      const body = JSON.parse(update[1].body);
      expect(body.settings.steps.map((step) => step.title)).toEqual(['Contact details', 'Requirements']);
      expect(body.settings.multiStepEnabled).toBe(true);
      expect(body.settings.whatsappEnabled).toBe(false);
      expect(body.fields[0].stepId).toBe(body.settings.steps[1].id);
    });
  }, 20000); // Form builder setup can exceed Vitest's default timeout in full CI shards.

  test('renders conditional children in an indented branch card beneath their parent', async () => {
    const conditionalForm = {
      ...FORM_FIXTURE,
      scope: 'generic',
      fields: [
        {
          id: 'root-question', sourceKind: 'custom', sourceKey: 'root-question', fieldType: 'dropdown',
          label: 'Interested in', optionsText: 'Shopify\nWordPress', options: ['Shopify', 'WordPress'],
          required: false, hidden: false, showWhen: null,
        },
        {
          id: 'child-question', sourceKind: 'custom', sourceKey: 'child-question', fieldType: 'text',
          label: 'Shopify Store URL', options: [], required: false, hidden: false,
          showWhen: { fieldId: 'root-question', fieldKey: 'root-question', value: 'Shopify' },
        },
      ],
    };

    const { container } = renderPage(conditionalForm);
    await openBuilder();

    expect(screen.getByText('Conditional flow')).toBeInTheDocument();
    expect(screen.getByText('Show question')).toBeInTheDocument();
    expect(screen.getByText('Add a sub question for an answer')).toBeInTheDocument();
    expect(screen.getByText('Each sub question stays attached to the answer that created it. A sub question can become the next parent.')).toBeInTheDocument();
    const childCard = container.querySelector('.wf-conditional-child-card');
    expect(childCard).toBeInTheDocument();
    expect(childCard).toHaveTextContent('Shopify');
    expect(childCard).toHaveTextContent('Shopify Store URL');
    expect(childCard.querySelector('[data-testid="wf-field-editor-grid"]')).toBeInTheDocument();
    expect(childCard.querySelector('.wf-conditional-config')).toBeNull();
  });

  test('limits conditional parents to dropdown and radio while children keep all editable field types', async () => {
    const { container } = renderPage({ ...FORM_FIXTURE, scope: 'generic' });
    await openBuilder();

    fireEvent.click(screen.getByRole('button', { name: /Add conditional flow/i }));

    const parentType = Array.from(container.querySelectorAll('select[aria-label^="Field type for"]'))
      .find((select) => Array.from(select.options).some((option) => option.value === 'radio'));
    expect(parentType).toBeTruthy();
    expect(parentType).not.toBeDisabled();
    expect(Array.from(parentType.options).map((option) => option.value)).toEqual(['dropdown', 'radio']);

    const parentCard = parentType.closest('.wf-field-card');
    fireEvent.change(parentCard.querySelector('.wf-generic-options-input'), { target: { value: 'Yes\nNo' } });
    fireEvent.click(screen.getByRole('button', { name: '+ Yes' }));

    const childCard = container.querySelector('.wf-conditional-child-card');
    const childType = childCard.querySelector('select[aria-label^="Field type for"]');
    expect(childType).not.toBeDisabled();
    expect(Array.from(childType.options).map((option) => option.value)).toEqual([
      'text', 'email', 'tel', 'textarea', 'number', 'dropdown', 'radio', 'date', 'url', 'checkbox', 'multiselect',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '+ Yes' }));
    expect(notifyError).toHaveBeenCalledWith('A sub question already exists for Yes.');

    fireEvent.change(childType, { target: { value: 'radio' } });
    fireEvent.change(childCard.querySelector('.wf-generic-options-input'), { target: { value: 'A\nB' } });
    fireEvent.click(within(childCard).getByRole('button', { name: '+ A' }));
    expect(container.querySelectorAll('.wf-conditional-child-card')).toHaveLength(2);

    const liveChildCard = container.querySelector('.wf-conditional-child-card');
    fireEvent.change(liveChildCard.querySelector('select[aria-label^="Field type for"]'), { target: { value: 'email' } });

    expect(container.querySelectorAll('.wf-conditional-child-card')).toHaveLength(1);
    expect(liveChildCard.querySelector('select[aria-label^="Field type for"]')).toHaveValue('email');
  }, 10000); // Conditional builder interactions can exceed 5s on loaded CI workers.

  test('offers dropdown and radio for an existing field that can create conditional children', async () => {
    const parentField = {
      id: 'lead-parent',
      sourceKind: 'lead_custom',
      sourceKey: 'business_type',
      fieldType: 'dropdown',
      label: 'Business type',
      optionsText: 'SaaS\nAgency',
      options: ['SaaS', 'Agency'],
      required: false,
      hidden: false,
      showWhen: null,
    };
    renderPage({ ...FORM_FIXTURE, scope: 'generic', fields: [parentField] }, [
      { id: 7, fieldKey: 'business_type', label: 'Business type', fieldType: 'dropdown', options: ['SaaS', 'Agency'] },
    ]);
    await openBuilder();

    const parentType = screen.getByRole('combobox', { name: 'Field type for Business type' });
    expect(parentType).not.toBeDisabled();
    expect(Array.from(parentType.options).map((option) => option.value)).toEqual(['dropdown', 'radio']);
    expect(screen.getByRole('button', { name: '+ SaaS' })).toBeInTheDocument();

    fireEvent.change(parentType, { target: { value: 'radio' } });
    expect(parentType).toHaveValue('radio');
    expect(screen.getByText('Radio layout')).toBeInTheDocument();
  });

  test('preserves comma separators while editing conditional flow options', async () => {
    const conditionalForm = {
      ...FORM_FIXTURE,
      scope: 'generic',
      fields: [{
        id: 'root-question', sourceKind: 'custom', sourceKey: 'root-question', fieldType: 'dropdown',
        label: 'Interested in', optionsText: 'sea', options: ['sea'],
        required: false, hidden: false, showWhen: null,
      }],
    };

    renderPage(conditionalForm);
    await openBuilder();

    const options = screen.getByDisplayValue('sea');
    fireEvent.change(options, { target: { value: 'sea,' } });

    expect(options).toHaveValue('sea,');
  });

  test('restores unsaved changes after refresh without a native unload alert', async () => {
    const firstRender = renderPage();
    await openBuilder();
    holdFormUpdates();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Changed name' } });

    await waitFor(() => {
      expect(Object.keys(window.sessionStorage).some((key) => window.sessionStorage.getItem(key)?.includes('Changed name'))).toBe(true);
    });

    const event = new Event('beforeunload', { cancelable: true });
    const preventDefault = vi.spyOn(event, 'preventDefault');
    window.dispatchEvent(event);

    expect(preventDefault).not.toHaveBeenCalled();

    firstRender.unmount();
    renderPage();

    expect(await screen.findByDisplayValue('Changed name')).toBeInTheDocument();
    expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Unsaved changes',
      message: expect.stringContaining('continue editing'),
      confirmText: 'Continue editing',
      cancelText: 'Discard changes',
    }));
  });

  test('asks for confirmation before an internal navigation can discard changes', async () => {
    renderRoutedPage();
    await openBuilder();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Changed name' } });

    fireEvent.click(screen.getByRole('link', { name: 'Leave Web Forms' }));

    await waitFor(() => {
      expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Leave this form?',
        message: expect.stringContaining('will discard them'),
        confirmText: 'Continue editing',
        cancelText: 'Discard changes',
        confirmValue: false,
        cancelValue: true,
        dismissValue: false,
      }));
    });
    await waitFor(() => expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/dashboard'));
  });

  test('offers one form-specific sign-out decision and preserves edits when cancelled', async () => {
    renderRoutedPage();
    await openBuilder();
    expect(await confirmActiveFormExit()).toBeNull();
    holdFormUpdates();
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Changed name' } });
    const draftKey = 'globuscrm:web-form-draft:generic:14:1';
    await waitFor(() => expect(window.sessionStorage.getItem(draftKey)).toContain('Changed name'));

    notifyConfirm.mockResolvedValueOnce(false);
    let canSignOut;
    await act(async () => { canSignOut = await confirmActiveFormExit(); });
    expect(canSignOut).toBe(false);
    expect(notifyConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Unsaved changes',
      confirmText: 'Discard & sign out',
      cancelText: 'Continue editing',
      destructive: true,
    }));
    expect(screen.getByDisplayValue('Changed name')).toBeInTheDocument();
    expect(window.sessionStorage.getItem(draftKey)).toContain('Changed name');

    await act(async () => { canSignOut = await confirmActiveFormExit(); });
    expect(canSignOut).toBe(true);
    expect(window.sessionStorage.getItem(draftKey)).toBeNull();
  });

  test('travel logo selection immediately sends a multipart upload request', async () => {
    const { container } = renderTravelPage();
    await openBuilder();
    const input = container.querySelector('input[type="file"][accept="image/*"]');
    const file = new File(['logo bytes'], 'travel-logo.png', { type: 'image/png' });

    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/forms/logo-upload?scope=travel',
        expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
      );
    });
    const [, options] = fetchApiMock.mock.calls.find(([url]) => url === '/api/forms/logo-upload?scope=travel');
    expect(options.body.get('image')).toBe(file);
    expect(await screen.findByAltText('Form logo preview')).toHaveAttribute('src', 'https://objectstorage.example.com/travel-logo.png');
    expect(notifySuccess).toHaveBeenCalledWith('Logo uploaded to OCS.');
  });

  test('renders web form builder chrome and opens the embed + preview modals', async () => {

    renderPage();



    await openBuilder();

    expect(screen.getByRole('heading', { name: /Web Forms/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /New form/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Get embed code and URL/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Preview form/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Add fields/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Customize text and colors/i })).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Settings/i })).toBeInTheDocument();

    const stepRail = screen.getByRole('button', { name: /Add fields/i }).closest('aside');
    expect(stepRail).not.toHaveClass('card');
    within(stepRail).getAllByRole('button').forEach((button) => {
      expect(button).not.toHaveClass('btn-secondary');
    });

    expect(screen.getByTestId('wf-field-editor-grid')).toHaveStyle({

      gridTemplateColumns: 'minmax(220px, 1fr) minmax(180px, 0.8fr) minmax(260px, max-content)',

    });

    fireEvent.click(screen.getByRole('button', { name: /Settings/i }));

    await screen.findByText(/Send email notification to this address/i);

    const whatsappToggle = screen.getByRole('checkbox', { name: /Enable WhatsApp number field and same-as-phone checkbox/i });
    expect(whatsappToggle).not.toBeChecked();
    fireEvent.click(whatsappToggle);
    expect(whatsappToggle).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /^Save$/i }));
    await waitFor(() => {
      const update = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
      expect(update).toBeTruthy();
      expect(JSON.parse(update[1].body).settings.whatsappEnabled).toBe(true);
    });

    expect(screen.getByText('Logo and form text')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Upload/i })).toBeInTheDocument();

    expect(screen.getByText(/Send email notification to this address/i)).toBeInTheDocument();

    expect(screen.getByText(/Include an opt-in checkbox at the end of the form/i)).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Edit link/i })).toBeInTheDocument();

    expect(screen.queryByText(/Submit button label/i)).toBeNull();



    fireEvent.click(screen.getByRole('button', { name: /Get embed code and URL/i }));

    expect(screen.getAllByDisplayValue(/embed\/web-form\.html\?id=101/).length).toBeGreaterThan(0);

    expect(screen.getAllByDisplayValue(/document\.createElement\("iframe"\)/i).length).toBeGreaterThan(0);



    fireEvent.click(screen.getByRole('button', { name: /Preview form/i }));

    const previewFrame = screen.getByTitle('Web form preview');
    expect(previewFrame).toBeInTheDocument();
    expect(previewFrame).toHaveStyle({ height: 'auto', minHeight: '0px' });

    Object.defineProperty(previewFrame, 'contentWindow', { configurable: true, value: {} });
    window.dispatchEvent(new MessageEvent('message', {
      source: previewFrame.contentWindow,
      data: { source: 'gbs-web-form', type: 'size', height: 1234.2 },
    }));
    expect(previewFrame.style.height).toBe('1235px');
    expect(previewFrame.style.minHeight).toBe('0px');

  }, 10000); // Multi-panel builder and iframe assertions need CI runner headroom.



  test('locks Generic field types while keeping labels editable', async () => {
    const fields = [
      { ...FORM_FIXTURE.fields[0], id: 'name-field', sourceKey: 'name', label: 'Name', fieldType: 'number' },
      { ...FORM_FIXTURE.fields[0], id: 'email-field', sourceKey: 'email', label: 'Email', fieldType: 'text' },
      { ...FORM_FIXTURE.fields[0], id: 'phone-field', sourceKey: 'phone', label: 'Phone', fieldType: 'number' },
    ];
    renderPage({ ...FORM_FIXTURE, scope: 'generic', fields });
    await openBuilder();

    expect(screen.getByLabelText('Field type for Name')).toHaveTextContent('Text');
    expect(screen.getByLabelText('Field type for Email')).toHaveTextContent('Email');
    expect(screen.getByLabelText('Field type for Phone')).toHaveTextContent('Tel');
    expect(screen.queryByRole('combobox', { name: 'Field type for Name' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Field type for Name')).toHaveAttribute('title', 'Field type cannot be changed');
    expect(screen.getByLabelText('Field type for Name')).toHaveStyle({ height: '34px' });
    expect(screen.getByLabelText('Field type for Name').style.background).toBe(
      'var(--surface-muted, var(--input-bg, #f5f6f8))',
    );
    expect(screen.getByLabelText('Field type for Name').querySelector('svg')).not.toBeInTheDocument();

    const nameLabel = screen.getByDisplayValue('Name');
    expect(nameLabel).not.toBeDisabled();
    fireEvent.change(nameLabel, { target: { value: 'Full name' } });
    expect(screen.getByDisplayValue('Full name')).toBeInTheDocument();
  });

  test('keeps Travel field types editable', async () => {
    const phoneField = { ...FORM_FIXTURE.fields[0], sourceKey: 'phone', label: 'Phone', fieldType: 'number' };
    renderTravelPage({ ...FORM_FIXTURE, scope: 'travel', fields: [phoneField] });
    await openBuilder();

    const phoneType = screen.getByRole('combobox', { name: 'Field type for Phone' });
    expect(phoneType).not.toBeDisabled();
    expect(phoneType).toHaveValue('number');
    expect(within(phoneType).queryByRole('option', { name: 'Tel' })).toBeNull();
  });

  test('opens contact picker with dynamic fields from Contacts and Leads pages', async () => {

    renderPage();



    await openBuilder();

    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));



    await waitFor(() => {

      expect(fetchApiMock).toHaveBeenCalledWith('/api/lead-custom-fields');

    });

    expect(await screen.findByText('CONTACT FIELDS')).toBeInTheDocument();

    const picker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');
    expect(window.getComputedStyle(picker.closest('.wf-section-actions')).zIndex).toBe('1300');
    expect(window.getComputedStyle(picker).backgroundColor).toBe('rgb(255, 255, 255)');
    expect(window.getComputedStyle(picker.querySelector('.wf-field-picker-list')).overflow).toBe('auto');
    const leadIdItem = within(picker).getByText('Lead ID').closest('.wf-field-picker-item');
    expect(within(leadIdItem).getByText('automatic')).toBeInTheDocument();
    expect(leadIdItem.tagName).toBe('DIV');

    expect(screen.queryByText('Contact and lead custom fields')).toBeNull();

    expect(screen.getByText('Submit source')).toBeInTheDocument();

    expect(screen.getByText('Keyword')).toBeInTheDocument();

  });

  test('loads configured options when a lead custom choice field is added', async () => {
    renderPage(FORM_FIXTURE, [
      { id: 7, fieldKey: 'business_type', label: 'Business type', fieldType: 'dropdown', options: ['SaaS', 'E-Commerce', 'Freelancer'], placeholder: 'Select one' },
    ]);

    await openBuilder();
    const fieldActions = within(document.querySelector('#wf-fields .wf-section-actions'));
    fireEvent.click(fieldActions.getByRole('button', { name: /Add contact fields/i }));
    const picker = within(document.querySelector('.wf-field-picker'));
    fireEvent.click(await picker.findByRole('button', { name: /Business type.*custom/i }));

    expect(await screen.findByDisplayValue('SaaS, E-Commerce, Freelancer')).toBeInTheDocument();
  }, 20000); // Picker setup can exceed Vitest's default timeout in full CI shards.

  test('keeps edited lead custom choice options isolated to the current web form', async () => {
    const leadFields = [
      { id: 7, fieldKey: 'business_type', label: 'Business type', fieldType: 'dropdown', options: ['Organization default'] },
    ];
    const form = {
      ...FORM_FIXTURE,
      name: 'Per-form choices',
      fields: [{
        id: 'business-type',
        sourceKind: 'lead_custom',
        sourceKey: 'business_type',
        fieldType: 'dropdown',
        label: 'Business type',
        options: ['Form A', 'Form B'],
        optionsCustomized: true,
        required: false,
        hidden: false,
        width: 'full',
      }],
    };

    renderPage(form, leadFields);
    await openBuilder('Per-form choices');

    const optionsInput = await screen.findByDisplayValue('Form A, Form B');
    expect(screen.queryByDisplayValue('Organization default')).toBeNull();
    fireEvent.change(optionsInput, { target: { value: 'Form A, Exclusive option' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Save|Saving…)$/ }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).fields[0]).toEqual(expect.objectContaining({
        options: ['Form A', 'Exclusive option'],
        optionsCustomized: true,
      }));
    });
  });

  test('creates a lead field from the Generic contact picker plus action', async () => {
    let customFields = [
      { id: 1, fieldKey: 'submit_source', label: 'Submit source', fieldType: 'text' },
    ];
    // Configure every response before mount so the initial effect cannot
    // fetch a different field catalogue than the one this test owns.
    renderPage(FORM_FIXTURE, customFields, undefined, (baseFetch) => {
      fetchApiMock.mockImplementation((url, opts) => {
        const method = opts?.method || 'GET';
        if (url === '/api/lead-custom-fields' && method === 'GET') {
          return Promise.resolve(customFields);
        }
        if (url === '/api/lead-custom-fields' && method === 'POST') {
          const body = JSON.parse(opts.body);
          const created = { id: 91, fieldKey: 'referral_source', ...body };
          customFields = [...customFields, created];
          return Promise.resolve(created);
        }
        return baseFetch(url, opts);
      });
    });

    await openBuilder();
    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const picker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');
    fireEvent.click(within(picker).getByRole('button', { name: /Add lead custom field/i }));

    const dialog = await screen.findByRole('dialog', { name: /Add Lead Field/i });
    expect(within(dialog).getByLabelText('Field Type')).not.toBeDisabled();
    fireEvent.change(within(dialog).getByPlaceholderText('e.g. Referral Source'), {
      target: { value: 'Referral Source' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Field/i }));

    await waitFor(() => {
      expect(fetchApiMock).toHaveBeenCalledWith(
        '/api/lead-custom-fields',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            label: 'Referral Source',
            fieldType: 'text',
            isRequired: false,
          }),
        }),
      );
    });
    expect(notifySuccess).toHaveBeenCalledWith('Field created');
    expect(screen.queryByPlaceholderText('Type to search')).toBeNull();
    expect(await screen.findByDisplayValue('Referral Source')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const reopenedPicker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');
    const addedItem = within(reopenedPicker).getByText('Referral Source').closest('.wf-field-picker-item');
    expect(addedItem).toHaveAttribute('title', 'Already added to form');
    expect(within(addedItem).getByText('Added')).toBeInTheDocument();
  }, 20000); // Multi-dialog integration flow needs headroom on loaded CI runners.

  test('shows duplicate field API errors below the Generic lead-field label', async () => {
    renderPage(FORM_FIXTURE, [], undefined, (baseFetch) => {
      fetchApiMock.mockImplementation((url, opts) => {
        if (url === '/api/lead-custom-fields' && opts?.method === 'POST') {
          const error = new Error('A built-in field with this name already exists');
          error.code = 'RESERVED_FIELD_KEY';
          return Promise.reject(error);
        }
        return baseFetch(url, opts);
      });
    });

    await openBuilder();
    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const picker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');
    fireEvent.click(within(picker).getByRole('button', { name: /Add lead custom field/i }));

    const dialog = await screen.findByRole('dialog', { name: /Add Lead Field/i });
    const labelInput = within(dialog).getByPlaceholderText('e.g. Referral Source');
    fireEvent.change(labelInput, { target: { value: 'Phone' } });
    fireEvent.blur(labelInput);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A field with this name already exists.');
    expect(labelInput).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: /Save Field/i }));
    expect(fetchApiMock).not.toHaveBeenCalledWith(
      '/api/lead-custom-fields',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(notifySuccess).not.toHaveBeenCalledWith('Field created');
  }, 10000); // Dialog interaction can exceed 5s on loaded CI workers.

  test('hides legacy custom fields that collide with Generic built-in fields', async () => {
    renderPage(FORM_FIXTURE, [
      { id: 9, fieldKey: 'phone', label: 'Phone', fieldType: 'text' },
      { id: 10, fieldKey: 'company_phone', label: 'Company phone', fieldType: 'text' },
    ]);

    await openBuilder();
    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const picker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');

    expect(within(picker).getByRole('button', { name: /^Phonephone$/i })).toBeInTheDocument();
    expect(within(picker).queryByRole('button', { name: /^Phonecustom$/i })).toBeNull();
    expect(within(picker).getByRole('button', { name: /^Company phonecustom$/i })).toBeInTheDocument();
  }, 20000); // Builder setup and picker rendering need CI runner headroom.

  test('hides redundant Generic fields and shows the pickup field key', async () => {
    renderPage(FORM_FIXTURE, [
      { id: 11, fieldKey: 'pickup', label: 'pickup', fieldType: 'text' },
      { id: 12, fieldKey: 'jobRoles', label: 'Job Roles', fieldType: 'text' },
      { id: 13, fieldKey: 'organization', label: 'Organization', fieldType: 'text' },
    ]);

    await openBuilder();
    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const picker = screen.getByPlaceholderText('Type to search').closest('.wf-field-picker');

    expect(within(picker).getByRole('button', { name: /^pickuppickup$/i })).toBeInTheDocument();
    expect(within(picker).queryByText('Job Roles')).toBeNull();
    expect(within(picker).queryByText('Organization')).toBeNull();
    expect(within(picker).getByRole('button', { name: /^Job Title(title)?$/i })).toBeInTheDocument();
    expect(within(picker).getByRole('button', { name: /^Company(company)?$/i })).toBeInTheDocument();
  }, 10000);

  test('does not show the lead-field plus action in the Travel form picker', async () => {
    renderTravelPage();
    await openBuilder();

    fireEvent.click(screen.getByRole('button', { name: /Add contact fields/i }));
    const search = await screen.findByPlaceholderText('Type to search');
    const picker = search.closest('.wf-field-picker');
    expect(picker).not.toBeNull();
    expect(within(picker).getByText('CONTACT FIELDS')).toBeInTheDocument();
    expect(within(picker).queryByText('Lead ID')).toBeNull();
    expect(within(picker).queryByRole('button', { name: /Add lead custom field/i })).toBeNull();
  }, 10000); // Loaded CI runners can exceed 5s rendering this multi-step builder flow.

  test('supports draft edits and save on the form name field', async () => {

    renderPage();



    await openBuilder();

    const [nameField] = await screen.findAllByDisplayValue('Brand intake');

    fireEvent.change(nameField, { target: { value: 'Saved form' } });

    expect(screen.getByText(/Unsaved changes/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^(Save|Saving…)$/ }));



    await waitFor(() => {

      expect(fetchApiMock).toHaveBeenCalledWith(

        '/api/forms/101',

        expect.objectContaining({ method: 'PUT' }),

      );

    });

    const renameCall = fetchApiMock.mock.calls.find(
      ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
    );
    // Renaming the header name must not rewrite the slug — public links use the stable id.
    expect(JSON.parse(renameCall[1].body)).toEqual(
      expect.objectContaining({ name: 'Saved form', slug: 'brand-intake' }),
    );

    expect(notifySuccess).toHaveBeenCalledWith('Form saved');

  });

  test('does not autosave or manually save a Generic form with a blank name', async () => {
    renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getAllByDisplayValue('Brand intake')[0], { target: { value: '   ' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    expect(screen.getByText('Form name is required')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    expect(notifyError).toHaveBeenCalledWith('Form name is required');
    vi.useRealTimers();
  });

  test('keeps autosave off for a form until its own checkbox is enabled', async () => {
    const manualSaveForm = {
      ...FORM_FIXTURE,
      settings: Object.fromEntries(
        Object.entries(FORM_FIXTURE.settings).filter(([key]) => key !== 'autoSaveEnabled'),
      ),
    };
    renderPage(manualSaveForm);
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Manual only' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    expect(screen.getByRole('checkbox', { name: 'Auto save this form' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto save this form' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const updates = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0][1].body).settings.autoSaveEnabled).toBe(true);
    vi.useRealTimers();
  });

  test('persists turning autosave off before the form is reopened', async () => {
    renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto save this form' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const updates = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0][1].body).settings.autoSaveEnabled).toBe(false);
    expect(screen.getByRole('checkbox', { name: 'Auto save this form' })).not.toBeChecked();
    vi.useRealTimers();

    fireEvent.click(screen.getByRole('button', { name: 'Back to all forms' }));
    await act(async () => { await Promise.resolve(); });
    await openBuilder();
    expect(screen.getByRole('checkbox', { name: 'Auto save this form' })).not.toBeChecked();
  }, 10_000);

  test('keeps manual Save floating at the top-right', async () => {
    renderPage();
    await openBuilder();

    const saveButton = screen.getByRole('button', { name: /^Save$/ });
    expect(saveButton).toHaveClass('wf-floating-save');
    expect(saveButton.parentElement).toHaveClass('wf-page-actions');
    expect(getComputedStyle(saveButton).position).toBe('fixed');
    expect(getComputedStyle(saveButton).right).toBe('32px');
    expect(getComputedStyle(saveButton).top).toBe('80px');
    expect(getComputedStyle(saveButton).bottom).toBe('auto');
  });

  test('autosaves the newest field edit immediately without clicking Save', async () => {
    renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Full name' } });
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const updates = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0][1].body).fields[0]).toEqual(expect.objectContaining({ label: 'Full name' }));
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
  });

  test('finishes immediate autosave under development Strict Mode', async () => {
    installFetchMock();
    render(
      <StrictMode>
        <AuthContext.Provider value={{ user: { id: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}>
          <WebForms />
        </AuthContext.Provider>
      </StrictMode>,
    );
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Full name' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(1);
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
    expect(screen.queryByText('Saving…', { selector: 'span' })).not.toBeInTheDocument();
  });

  test('coalesces rapid edits into one autosave request', async () => {
    renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    const label = screen.getByDisplayValue('Name');
    fireEvent.change(label, { target: { value: 'F' } });
    fireEvent.change(label, { target: { value: 'Full' } });
    fireEvent.change(label, { target: { value: 'Full name' } });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    const updates = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0][1].body).fields[0]).toEqual(expect.objectContaining({ label: 'Full name' }));
  });

  test('keeps newer edits when an older autosave response resolves', async () => {
    renderPage();
    await openBuilder();
    const regularFetch = fetchApiMock.getMockImplementation();
    let resolveFirstSave;
    let putCount = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/forms/101' && opts?.method === 'PUT') {
        putCount += 1;
        const body = JSON.parse(opts.body);
        const response = { ...FORM_FIXTURE, ...body, fields: body.fields, style: body.style, settings: body.settings };
        if (putCount === 1) return new Promise((resolve) => { resolveFirstSave = () => resolve(response); });
        return Promise.resolve(response);
      }
      return regularFetch(url, opts);
    });
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    const label = screen.getByDisplayValue('Name');
    fireEvent.change(label, { target: { value: 'First edit' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Saving…', { selector: 'span' })).toBeInTheDocument();

    fireEvent.change(label, { target: { value: 'Newest edit' } });
    await act(async () => {
      resolveFirstSave();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(label).toHaveValue('Newest edit');
    const updates = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT');
    expect(updates).toHaveLength(2);
    expect(JSON.parse(updates[1][1].body).fields[0]).toEqual(expect.objectContaining({ label: 'Newest edit' }));
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
  });

  test('manual Save flushes the pending autosave without a duplicate request', async () => {
    renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Manual flush' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(1);
    expect(notifySuccess).toHaveBeenCalledWith('Form saved');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(1);
  });

  test('retains the draft after autosave failure and manual Save retries it', async () => {
    renderPage();
    await openBuilder();
    const regularFetch = fetchApiMock.getMockImplementation();
    let putCount = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/forms/101' && opts?.method === 'PUT') {
        putCount += 1;
        if (putCount === 1) return Promise.reject(new Error('offline'));
      }
      return regularFetch(url, opts);
    });
    fetchApiMock.mockClear();
    vi.useFakeTimers();
    const draftKey = 'globuscrm:web-form-draft:generic:14:1';

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Retry me' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(screen.getByText('Autosave failed — click Save to retry')).toBeInTheDocument();
    expect(window.sessionStorage.getItem(draftKey)).toContain('Retry me');
    expect(notifyError).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(putCount).toBe(2);
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
    expect(window.sessionStorage.getItem(draftKey)).toBeNull();
  });

  test('cancels a pending autosave when the builder unmounts', async () => {
    const view = renderPage();
    await openBuilder();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Do not persist after unmount' } });
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
  });

  test('stops a hung autosave after 1 second and keeps the draft retryable', async () => {
    renderPage();
    await openBuilder();
    const regularFetch = fetchApiMock.getMockImplementation();
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/forms/101' && opts?.method === 'PUT') {
        return new Promise((_resolve, reject) => {
          opts.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
        });
      }
      return regularFetch(url, opts);
    });
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Timeout-safe draft' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Saving…', { selector: 'span' })).toBeInTheDocument();

    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });

    expect(screen.getByText('Autosave failed — click Save to retry')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save$/ })).toBeEnabled();
    expect(window.sessionStorage.getItem('globuscrm:web-form-draft:generic:14:1')).toContain('Timeout-safe draft');
  });

  test('manual Save interrupts a hung autosave and retries immediately', async () => {
    renderPage();
    await openBuilder();
    const regularFetch = fetchApiMock.getMockImplementation();
    let putCount = 0;
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/forms/101' && opts?.method === 'PUT') {
        putCount += 1;
        if (putCount === 1) {
          return new Promise((_resolve, reject) => {
            opts.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
          });
        }
      }
      return regularFetch(url, opts);
    });
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Manual recovery' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const savingButton = screen.getByRole('button', { name: 'Saving…' });
    expect(savingButton).toBeEnabled();

    await act(async () => {
      fireEvent.click(savingButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(putCount).toBe(2);
    expect(screen.getByText('All changes saved')).toBeInTheDocument();
    expect(notifySuccess).toHaveBeenCalledWith('Form saved');
  });

  test('leaving and reopening a form clears a stale saving state', async () => {
    renderPage();
    await openBuilder();
    holdFormUpdates();
    fetchApiMock.mockClear();
    vi.useFakeTimers();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Pending edit' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back to all forms' }));
      await Promise.resolve();
    });
    vi.useRealTimers();
    await openBuilder();

    expect(screen.getByRole('button', { name: /^Save$/ })).toBeDisabled();
    expect(screen.queryByText('Saving…', { selector: 'span' })).not.toBeInTheDocument();
  }, 10000);

  test('rejects clearing and saving the form title', async () => {

    renderPage();



    await openBuilder();

    const [nameField] = await screen.findAllByDisplayValue('Brand intake');

    fireEvent.change(nameField, { target: { value: '' } });

    expect(nameField).toHaveValue('');

    fetchApiMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT')).toHaveLength(0);
    expect(screen.getByText('Form name is required')).toBeInTheDocument();
    expect(notifyError).toHaveBeenCalledWith('Form name is required');

  });

  test('keeps the internal form name and the public display title independent', async () => {

    renderPage();



    await openBuilder();

    const matches = await screen.findAllByDisplayValue('Brand intake');

    expect(matches).toHaveLength(2);

    fireEvent.change(matches[1], { target: { value: 'Public title' } });

    expect(matches[0]).toHaveValue('Brand intake');

    expect(matches[1]).toHaveValue('Public title');

    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));



    await waitFor(() => {

      const saveCall = fetchApiMock.mock.calls.find(

        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',

      );

      expect(saveCall).toBeTruthy();

      const body = JSON.parse(saveCall[1].body);

      expect(body.name).toBe('Brand intake');

      expect(body.settings).toEqual(expect.objectContaining({ formTitle: 'Public title' }));

      // Renames must not rewrite the slug — public links use the stable id.
      expect(body.slug).toBe('brand-intake');

    });

    expect(notifySuccess).toHaveBeenCalledWith('Form saved');

  });

  test('saves edits across fields, settings, and colors in one request', async () => {
    renderPage();

    await openBuilder();

    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Full name' } });
    fireEvent.change(screen.getByDisplayValue('Submit'), { target: { value: 'Send request' } });
    const formColorPicker = screen.getAllByLabelText('Form color *').find((element) => element.type === 'color');
    const buttonColorPicker = screen.getAllByLabelText('Color of Submit button *').find((element) => element.type === 'color');
    fireEvent.change(formColorPicker, { target: { value: '#F4F5F6' } });
    fireEvent.change(buttonColorPicker, { target: { value: '#99B177' } });

    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      const body = JSON.parse(saveCall[1].body);
      expect(body.fields[0]).toEqual(expect.objectContaining({ label: 'Full name' }));
      expect(body.settings).toEqual(expect.objectContaining({ submitButtonLabel: 'Send request' }));
      expect(body.style).toEqual(expect.objectContaining({ formColor: '#F4F5F6', buttonColor: '#99B177' }));
    });

    expect(notifySuccess).toHaveBeenCalledWith('Form saved');
  });

  test('saves the title and description spacing controls', async () => {
    renderPage({ ...FORM_FIXTURE, scope: 'generic' });
    await openBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));

    const titleDescriptionGap = screen.getByText('Title to description gap (px)').closest('label').querySelector('input');
    const descriptionFieldsGap = screen.getByText('Description to fields gap (px)').closest('label').querySelector('input');
    fireEvent.change(titleDescriptionGap, { target: { value: '28' } });
    fireEvent.change(descriptionFieldsGap, { target: { value: '36' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Save|Saving…)$/ }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).style).toEqual(expect.objectContaining({
        titleDescriptionGap: 28,
        descriptionFieldsGap: 36,
      }));
    });
  }, 10000);

  test('saves the selected desktop two-column layout', async () => {
    renderPage({ ...FORM_FIXTURE, scope: 'generic' });
    await openBuilder();

    fireEvent.click(screen.getByRole('button', { name: 'Layout' }));
    const desktopColumns = screen.getByText('Desktop columns').closest('label').querySelector('select');
    fireEvent.change(desktopColumns, { target: { value: 'two' } });
    fireEvent.click(screen.getByRole('button', { name: /^(Save|Saving…)$/ }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).style).toEqual(expect.objectContaining({
        layoutColumns: 'two',
      }));
    });
  }, 10000);

  test('custom choice fields expose an editable options textarea', async () => {

    const customForm = {

      ...FORM_FIXTURE,

      name: 'Choice form',

      slug: 'choice-form',

      fields: [

        {

          id: 'field-2',

          sourceKind: 'custom',

          sourceKey: 'custom_gender',

          fieldType: 'dropdown',

          label: 'Gender',

          placeholder: '',

          helpText: '',

          required: false,

          hidden: false,

          options: ['Male', 'Female'],

          width: 'full',

        },

      ],

    };



    renderPage(customForm);



    await openBuilder('Choice form');

    expect(screen.getByText('Options')).toBeInTheDocument();

    expect(screen.getByDisplayValue('Male, Female')).toBeInTheDocument();

  });

  test('saves horizontal radio layout for choice fields', async () => {
    const radioForm = {
      ...FORM_FIXTURE,
      name: 'Radio form',
      slug: 'radio-form',
      fields: [
        {
          id: 'field-radio',
          sourceKind: 'custom',
          sourceKey: 'platform',
          fieldType: 'radio',
          label: 'Which platform?',
          placeholder: '',
          helpText: '',
          required: false,
          hidden: false,
          options: ['TikTok', 'Instagram', 'Both'],
          width: 'full',
        },
      ],
    };

    renderPage(radioForm);
    await openBuilder('Radio form');

    const layoutSelect = screen.getByText('Radio layout').closest('label').querySelector('select');
    expect(layoutSelect).toHaveValue('vertical');
    fireEvent.change(layoutSelect, { target: { value: 'horizontal' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      const saveCall = fetchApiMock.mock.calls.find(
        ([url, opts]) => url === '/api/forms/101' && opts?.method === 'PUT',
      );
      expect(saveCall).toBeTruthy();
      expect(JSON.parse(saveCall[1].body).fields[0].choiceLayout).toBe('horizontal');
    });
  });



  test('hidden date fields expose a date picker for the default value', async () => {

    const dateForm = {

      ...FORM_FIXTURE,

      name: 'Date form',

      slug: 'date-form',

      fields: [

        {

          id: 'field-3',

          sourceKind: 'custom',

          sourceKey: 'custom_birth_date',

          fieldType: 'date',

          label: 'Birth date',

          placeholder: '',

          helpText: '',

          required: false,

          hidden: true,

          defaultValue: '',

          options: [],

          width: 'full',

        },

      ],

    };



    renderPage(dateForm);



    await openBuilder('Date form');

    expect(document.querySelector('input[type="date"]')).toBeTruthy();

  });
});

test.each(['generic', 'wellness', 'travel'])('View All Leads is available only for Generic CRM (%s)', async (vertical) => {
  installFetchMock();
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { vertical } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');
  expect(screen.queryByRole('button', { name: 'View All Leads' }) !== null).toBe(vertical === 'generic');
  expect(screen.queryByRole('button', { name: 'New Folder' }) !== null).toBe(vertical === 'generic');
  if (vertical === 'generic') {
    fireEvent.click(screen.getByRole('button', { name: 'View All Leads' }));
    expect(screen.getByRole('dialog', { name: /Leads .* Brand intake/ })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Close dialog'));
  }
});

test('places library controls beside their related headings without moving their actions', async () => {
  installFetchMock();
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');

  const pageHeader = document.querySelector('.wf-library-page-header > header');
  const pageActions = pageHeader.querySelector('.wf-page-actions');
  const libraryHead = document.querySelector('.wf-library-head');
  const search = within(pageActions).getByPlaceholderText('Search forms');
  const folderToolbar = libraryHead.querySelector('.wf-folder-toolbar');

  expect(within(pageActions).getByRole('button', { name: 'New form' })).toBeEnabled();
  expect(search).toBeEnabled();
  expect(within(libraryHead).getByRole('heading', { name: 'All web forms' })).toBeInTheDocument();
  expect(within(folderToolbar).getByRole('button', { name: 'New Folder' })).toBeEnabled();
});

test('uses fluid grids for the library header and folder controls', async () => {
  installFetchMock();
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');

  const pageHeader = document.querySelector('.wf-library-page-header > header');
  const pageActions = pageHeader.querySelector('.wf-page-actions');
  const libraryHead = document.querySelector('.wf-library-head');

  expect(getComputedStyle(pageHeader).display).toBe('grid');
  expect(getComputedStyle(pageActions).display).toBe('grid');
  expect(getComputedStyle(libraryHead).display).toBe('grid');
});

test('keeps each Generic form field editor on one row without widening the page', async () => {
  renderPage({
    ...FORM_FIXTURE,
    scope: 'generic',
    fields: [
      ...FORM_FIXTURE.fields,
      { ...FORM_FIXTURE.fields[0], id: 'field-email', sourceKey: 'email', fieldType: 'email', label: 'Email' },
    ],
  });
  await openBuilder();

  const fieldGrid = document.querySelector('.wf-field-grid');
  const editorGrid = document.querySelector('.wf-generic-field-editor-grid');

  expect(getComputedStyle(fieldGrid).minWidth).toBe('0px');
  expect(getComputedStyle(fieldGrid).maxWidth).toBe('100%');
  expect(getComputedStyle(editorGrid).minWidth).toBe('0px');
  expect(getComputedStyle(editorGrid).maxWidth).toBe('100%');
  expect(getComputedStyle(editorGrid).flexWrap).toBe('nowrap');
  const emailActions = document.querySelector('.wf-email-validation-controls')?.closest('.wf-field-editor-actions');
  expect(emailActions).not.toBeNull();
  expect(getComputedStyle(emailActions).maxWidth).toBe('calc(100% - 16px)');
});

test('uses a smaller card title in the compact Web Forms layout', async () => {
  installFetchMock();
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');

  const componentCss = Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent)
    .join('\n');
  const compactTitleRule = componentCss.match(
    /@container generic-main \(max-width: 1199px\)[\s\S]*?body\[data-vertical="generic"\] \.app-main > main\.generic-page-content > \.web-form-builder \.wf-forms-library \.wf-library-card \.wf-library-card-title\s*\{([^}]*)\}/,
  );

  expect(compactTitleRule).not.toBeNull();
  expect(compactTitleRule[1]).toMatch(/font-size:\s*0\.70rem\s*!important/);
});

test('matches the Generic Leads page outer gap while using the available space above the build footer', async () => {
  const previousVertical = document.body.getAttribute('data-vertical');
  document.body.setAttribute('data-vertical', 'generic');

  try {
    installFetchMock();
    render(
      <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}>
        <div className="app-main">
          <main className="generic-page-content">
            <WebForms />
          </main>
        </div>
      </AuthContext.Provider>,
    );
    await screen.findByText('Brand intake');

    const main = document.querySelector('.app-main > main.generic-page-content');
    const library = main.querySelector('.web-form-builder:has(> .wf-library-page-header)');
    expect(getComputedStyle(main).paddingTop).toBe('1rem');
    expect(getComputedStyle(main).paddingRight).toBe('1rem');
    expect(getComputedStyle(main).paddingBottom).toBe('1rem');
    expect(getComputedStyle(main).paddingLeft).toBe('1rem');
    expect(parseFloat(getComputedStyle(library).paddingBottom)).toBe(0);
  } finally {
    if (previousVertical === null) document.body.removeAttribute('data-vertical');
    else document.body.setAttribute('data-vertical', previousVertical);
  }
});

test('marquees an overflowing web-form title fully from right to left on a shared readable cycle', async () => {
  renderPage({
    ...FORM_FIXTURE,
    name: 'Untitled form - 24 Nov 2026 customer enquiry campaign',
  });

  const title = await screen.findByRole('heading', {
    name: 'Untitled form - 24 Nov 2026 customer enquiry campaign',
  });
  const titleText = title.querySelector('.wf-library-card-title-text');

  Object.defineProperties(title, {
    clientWidth: { configurable: true, value: 160 },
  });
  Object.defineProperties(titleText, {
    scrollWidth: { configurable: true, value: 360 },
  });
  fireEvent(window, new Event('resize'));

  await waitFor(() => expect(title).toHaveClass('is-overflowing'));
  expect(title).toHaveStyle({
    '--wf-title-marquee-distance': '200px',
    '--wf-title-marquee-start': '160px',
    '--wf-title-marquee-duration': '24s',
  });
  const componentCss = Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent)
    .join('\n');
  const marqueeAnimation = componentCss.match(
    /\.wf-library-card-title\.is-overflowing \.wf-library-card-title-text\s*\{[^}]*animation:\s*([^;]+);/,
  );
  expect(marqueeAnimation).not.toBeNull();
  expect(marqueeAnimation[1]).not.toMatch(/\balternate\b/);
  expect(componentCss).toMatch(
    /@keyframes wf-library-title-marquee\s*\{\s*from\s*\{\s*transform:\s*translateX\(var\(--wf-title-marquee-start\)\);\s*\}\s*to\s*\{\s*transform:\s*translateX\(-100%\);\s*\}\s*\}/,
  );
  expect(within(title.closest('.wf-library-card')).getByRole('button', { name: 'Open builder' })).toBeEnabled();
});

test('shows the created time beside the submission count without repeating the slug', async () => {
  renderPage(FORM_FIXTURE, undefined, {
    user: { userId: 1, role: 'ADMIN' },
    tenant: { id: 14, vertical: 'generic' },
  }, (baseFetch) => {
    fetchApiMock.mockImplementation((url, opts) => {
      if (url === '/api/landing-form-config/access') return Promise.resolve({ canManage: true });
      if (url === '/api/landing-form-config/mine') return Promise.resolve({ webFormId: FORM_FIXTURE.id });
      return baseFetch(url, opts);
    });
  });

  const title = await screen.findByRole('heading', { name: 'Brand intake' });
  const card = title.closest('.wf-library-card');
  const submissionCount = within(card).getByText('3 submits');
  const createdTime = within(card).getByText(/Created 24 Nov 2026/);
  const summary = submissionCount.closest('.wf-library-meta-summary');
  const actions = card.querySelector('.wf-library-actions');
  const cardStyle = getComputedStyle(card);

  expect(within(card).queryByText('brand-intake')).toBeNull();
  expect(summary).not.toBeNull();
  expect(summary).toContainElement(createdTime);
  expect(getComputedStyle(summary).display).toBe('flex');
  expect(getComputedStyle(summary).justifyContent).toBe('space-between');
  expect(getComputedStyle(submissionCount).textAlign).toBe('left');
  expect(getComputedStyle(createdTime).textAlign).toBe('right');
  expect(cardStyle.gridTemplateRows).toBe('auto auto auto');
  expect(cardStyle.alignContent).toBe('start');
  expect(getComputedStyle(actions).alignSelf).toBe('start');
  expect(within(card).getByText('On landing page')).toBeInTheDocument();
});

test('clicking a Generic web-form submission opens its lead profile', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url.startsWith('/api/forms/101/leads?')) {
      return Promise.resolve({
        fields: FORM_FIXTURE.fields,
        total: 1,
        page: 1,
        limit: 10,
        leads: [{
          id: 501,
          contactId: 77,
          values: ['Submitted customer'],
          createdAt: '2026-10-26T10:00:00.000Z',
          updatedAt: '2026-10-26T10:00:00.000Z',
        }],
      });
    }
    return baseFetch(url, opts);
  });

  render(
    <MemoryRouter initialEntries={['/forms']}>
      <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}>
        <WebForms />
        <NavigationProbe />
      </AuthContext.Provider>
    </MemoryRouter>,
  );

  await screen.findByText('Brand intake');
  fireEvent.click(screen.getByRole('button', { name: 'View All Leads' }));
  fireEvent.click(await screen.findByRole('link', { name: 'Open submitted lead Submitted customer' }));

  expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/leads/77');
});

test('Changing folder views closes and resets the new folder editor', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');

  // Keep role/name assertions scoped to the small folder toolbar instead of
  // repeatedly computing accessibility styles across the entire builder DOM.
  const toolbar = within(document.querySelector('.wf-folder-toolbar'));
  fireEvent.click(toolbar.getByRole('button', { name: 'New Folder' }));
  fireEvent.change(screen.getByLabelText('Folder name'), { target: { value: 'Unused draft' } });
  fireEvent.click(toolbar.getByRole('button', { name: 'All Forms (1)' }));
  expect(screen.queryByLabelText('Folder name')).toBeNull();

  fireEvent.click(toolbar.getByRole('button', { name: 'New Folder' }));
  expect(screen.getByLabelText('Folder name')).toHaveValue('');
  fireEvent.click(toolbar.getByRole('button', { name: 'All Folders' }));
  expect(screen.queryByLabelText('Folder name')).toBeNull();
  fireEvent.click(toolbar.getByRole('button', { name: /Campaigns.*0/ }));
  expect(screen.getByText('Campaigns')).toBeInTheDocument();
});

function dragOverAt(target, dataTransfer, clientY) {
  const event = new Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperties(event, { clientY: { value: clientY }, dataTransfer: { value: dataTransfer } });
  fireEvent(target, event);
}

test('folder menus escape the library clipping area and dismiss when their anchor moves', async () => {
  installFetchMock();
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  const trigger = await screen.findByRole('button', { name: 'Move Brand intake to folder' });
  fireEvent.click(trigger);
  let menu = screen.getByRole('menu', { name: 'Folders for Brand intake' });
  expect(menu.parentElement).toBe(document.body);
  expect(menu.closest('.wf-library-content-scroll')).toBeNull();
  expect(menu).toHaveStyle({ position: 'fixed', boxSizing: 'border-box' });
  fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'New Folder' }));
  expect(screen.getByRole('menu')).toBeInTheDocument();
  fireEvent.scroll(menu);
  expect(screen.getByRole('menu')).toBeInTheDocument();
  fireEvent.scroll(document.querySelector('.wf-library-content-scroll'));
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger);
  menu = screen.getByRole('menu');
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  fireEvent.click(trigger);
  fireEvent.resize(window);
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

test('Generic forms can be filed into a manually created folder', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms' && opts?.silent) return Promise.resolve([{ ...FORM_FIXTURE, submissionCount: 8, folderId: null }]);
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([]);
    if (url === '/api/forms/folders' && opts?.method === 'POST') {
      const name = JSON.parse(opts.body).name;
      return Promise.resolve({ id: name === 'Campaigns' ? 9 : 10, name });
    }
    if (url === '/api/forms/101/folder' && opts?.method === 'PUT') return Promise.resolve({ id: 101, folderId: JSON.parse(opts.body).folderId });
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');
  expect(screen.queryByRole('button', { name: /Unfiled/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'New Folder' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Folder name' }), { target: { value: 'Campaigns' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
  fireEvent.click(screen.getByRole('button', { name: 'All Folders' }));
  expect(await screen.findByRole('button', { name: /Campaigns.*0/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'All Forms (1)' }));
  expect(screen.queryByRole('combobox', { name: 'Folder for Brand intake' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Move Brand intake to folder' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Campaigns' }));
  await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/101/folder', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ folderId: 9 }) })));
  fireEvent.click(screen.getByRole('button', { name: 'All Folders' }));
  expect(await screen.findByRole('button', { name: /Campaigns.*1/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'All Folders' }));
  expect(screen.getByText('Folder: Campaigns')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Move Brand intake to folder' }));
  expect(screen.getByRole('menuitem', { name: 'Move to All Forms' })).toBeEnabled();
  expect(screen.getByRole('menuitem', { name: 'Campaigns' })).toHaveAttribute('aria-current', 'true');
  fireEvent.click(screen.getByRole('menuitem', { name: 'New Folder' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'New folder name for Brand intake' }), { target: { value: 'Projects' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create and move' }));
  await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/101/folder', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ folderId: 10 }) })));
  expect(await screen.findByText('Folder: Projects')).toBeInTheDocument();
  fireEvent.focus(window);
  expect(await screen.findByText('8 submits')).toBeInTheDocument();
  expect(screen.getByText('Folder: Projects')).toBeInTheDocument();
  const formCard = screen.getByText('Brand intake').closest('article');
  const dataTransfer = { setData: vi.fn(), getData: vi.fn(() => '101'), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };
  const moveCallsBeforeDrop = fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101/folder' && opts?.method === 'PUT').length;
  fireEvent.dragStart(formCard, { dataTransfer });
  expect(dataTransfer.setDragImage).toHaveBeenCalledOnce();
  const [dragPreview] = dataTransfer.setDragImage.mock.calls[0];
  expect(dragPreview).not.toBe(formCard);
  expect(dragPreview).toHaveClass('wf-form-drag-preview');
  expect(dragPreview).toHaveTextContent('Moving form');
  expect(dragPreview).toHaveTextContent('Brand intake');
  expect(dragPreview.querySelector('svg')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'true');
  dragOverAt(screen.getByRole('button', { name: 'All Folders' }), dataTransfer, 300);
  expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('textbox', { name: 'Search folders' })).not.toHaveFocus();
  dragOverAt(screen.getByRole('button', { name: /Campaigns.*0/ }), dataTransfer, 300);
  expect(screen.getByRole('button', { name: /Campaigns.*0/ })).toHaveClass('wf-folder-drop-target');
  fireEvent.drop(screen.getByRole('button', { name: /Campaigns.*0/ }), { dataTransfer });
  await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url, opts]) => url === '/api/forms/101/folder' && opts?.method === 'PUT').length).toBe(moveCallsBeforeDrop + 1));
  expect(await screen.findByText('Folder: Campaigns')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Move Brand intake to folder' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Move to All Forms' }));
  await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/101/folder', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ folderId: null }) })));
  await waitFor(() => expect(screen.queryByText('Folder: Campaigns')).toBeNull());
}, 30000);

test.each([1, 5, 22, 50, 101])('all %i form cards can start a drag, including the final row', async (count) => {
  const forms = Array.from({ length: count }, (_, index) => ({ ...FORM_FIXTURE, id: 101 + index, name: `Form ${index + 1}`, slug: `form-${index + 1}` }));
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms' && !opts) return Promise.resolve(forms);
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    if (url.endsWith('/folder') && opts?.method === 'PUT') return Promise.resolve({});
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText(`Form ${count}`);
  const cards = document.querySelectorAll('.wf-library-card');
  expect(cards).toHaveLength(count);
  for (const card of cards) expect(card).toHaveAttribute('draggable', 'true');
  for (const index of [...new Set([0, Math.floor(count / 2), count - 1])]) {
    const form = forms[index];
    const dataTransfer = { setData: vi.fn(), getData: vi.fn(() => String(form.id)), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(cards[index], { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-webform-id', String(form.id));
    expect(cards[index]).toHaveClass('dragging');
    if (count === 22 && index === Math.floor(count / 2)) {
      const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
      dragOverAt(document.body, dataTransfer, 24);
      expect(scrollBy).toHaveBeenCalledWith(0, -18);
      scrollBy.mockRestore();
    }
    dragOverAt(document.querySelector('.wf-folder-picker > button'), dataTransfer, 300);
    const folder = document.querySelector('.wf-folder-picker-list button');
    if (count === 22 && index === Math.floor(count / 2)) {
      const list = document.querySelector('.wf-folder-picker-list');
      vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 260, height: 260 });
      dragOverAt(list, dataTransfer, 250);
      expect(list.scrollTop).toBe(18);
    }
    dragOverAt(folder, dataTransfer, 300);
    fireEvent.drop(folder, { dataTransfer });
    await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith(`/api/forms/${form.id}/folder`, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ folderId: 9 }) })));
    fireEvent.dragEnd(cards[index], { dataTransfer });
    expect(cards[index].querySelector('h4')).toHaveTextContent(form.name);
  }
}, 60000);

test('cancelled and failed folder drags leave the form in its original folder', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    if (url === '/api/forms/101/folder' && opts?.method === 'PUT') return Promise.reject(new Error('Move failed'));
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  const card = (await screen.findByText('Brand intake')).closest('article');
  const dataTransfer = { setData: vi.fn(), getData: vi.fn(() => '101'), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };
  fireEvent.dragStart(card, { dataTransfer });
  expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'true');
  fireEvent.dragEnd(card, { dataTransfer });
  expect(fetchApiMock).not.toHaveBeenCalledWith('/api/forms/101/folder', expect.anything());
  expect(card).not.toHaveClass('dragging');
  expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'false');
  fireEvent.dragStart(card, { dataTransfer });
  dragOverAt(screen.getByRole('button', { name: 'All Folders' }), dataTransfer, 300);
  const folder = screen.getByRole('button', { name: /Campaigns/ });
  fireEvent.drop(folder, { dataTransfer });
  await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Move failed'));
  expect(screen.getByText('Brand intake').closest('article')).toBeInTheDocument();
  expect(screen.queryByText('Folder: Campaigns')).toBeNull();
}, 10000);

test('a long press can move a form into a folder on touch devices', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    if (url === '/api/forms/101/folder' && opts?.method === 'PUT') return Promise.resolve({});
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  const card = (await screen.findByText('Brand intake')).closest('article');
  const originalElementFromPoint = document.elementFromPoint;
  const originalScrollBy = window.scrollBy;
  window.scrollBy = vi.fn();
  vi.useFakeTimers();
  try {
    fireEvent.touchStart(card, { touches: [{ clientX: 20, clientY: 300 }] });
    act(() => vi.advanceTimersByTime(250));
    expect(card).toHaveClass('dragging');
    expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.wf-form-drag-preview')).toHaveTextContent('Brand intake');
    const hitTest = vi.fn(() => screen.getByRole('button', { name: 'All Folders' }));
    document.elementFromPoint = hitTest;
    fireEvent.touchMove(document, { touches: [{ clientX: 25, clientY: 50 }] });
    expect(document.querySelector('.wf-form-drag-preview')).toHaveStyle({ left: '5px', top: '30px' });
    expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'true');
    hitTest.mockReturnValue(screen.getByRole('button', { name: /Campaigns/ }));
    fireEvent.touchEnd(document, { changedTouches: [{ clientX: 25, clientY: 50 }] });
    expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/101/folder', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ folderId: 9 }) }));
    expect(screen.getByRole('button', { name: 'All Folders' })).toHaveAttribute('aria-expanded', 'false');
  } finally {
    vi.useRealTimers();
    document.elementFromPoint = originalElementFromPoint;
    window.scrollBy = originalScrollBy;
  }
}, 10000);

test('Travel forms do not show folder controls', async () => {
  renderTravelPage();
  await screen.findByText('Brand intake');
  expect(screen.queryByRole('button', { name: 'New Folder' })).toBeNull();
  expect(fetchApiMock).not.toHaveBeenCalledWith('/api/forms/folders');
});

test('All Folders searches folders without adding them to the toolbar', async () => {
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([
      { id: 9, name: 'Campaigns' },
      { id: 10, name: 'Projects' },
    ]);
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');
  const toolbar = screen.getByLabelText('Form folders');
  expect(toolbar.children).toHaveLength(3);
  const folders = within(toolbar);
  const toggle = folders.getByRole('button', { name: 'All Folders' });
  fireEvent.click(toggle);
  fireEvent.change(folders.getByLabelText('Search folders'), { target: { value: 'proj' } });
  expect(folders.getByRole('button', { name: /Projects.*0/ })).toBeInTheDocument();
  expect(folders.queryByRole('button', { name: /Campaigns.*0/ })).toBeNull();
  fireEvent.click(folders.getByRole('button', { name: /Projects.*0/ }));
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(toggle).toHaveClass('wf-folder-active');
  fireEvent.click(toggle);
  expect(folders.getByLabelText('Search folders')).toHaveValue('');
  expect(folders.getByRole('button', { name: /Campaigns.*0/ })).toBeInTheDocument();
});

test.each([[null, false, false, false], [9, true, false, false], [null, true, true, false], [9, true, false, true]])('folder creation returns after Save (folder: %s, routed: %s, empty action: %s, retry: %s)', async (folderId, routed, emptyAction, failNextSave) => {
  const shouldRetry = failNextSave;
  const builderActions = () => within(document.querySelector('.wf-page-header'));
  const committedViews = [];
  const recordView = () => {
    const view = document.querySelector('.wf-builder-shell') ? 'builder' : 'library';
    if (committedViews.at(-1) !== view) committedViews.push(view);
  };
  installFetchMock({ ...FORM_FIXTURE, folderId });
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    if (url === '/api/forms/202' && opts?.method === 'PUT') {
      if (failNextSave) { failNextSave = false; return Promise.reject(new Error('Save failed')); }
      return Promise.resolve({ ...FORM_FIXTURE, id: 202, folderId: 9, ...JSON.parse(opts.body) });
    }
    return baseFetch(url, opts);
  });
  const page = <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>;
  const profiledPage = <Profiler id="folder-form" onRender={recordView}>{page}</Profiler>;
  render(routed ? <MemoryRouter initialEntries={['/forms']}>{profiledPage}<NavigationProbe /></MemoryRouter> : profiledPage);
  await screen.findByText('Brand intake');
  const toolbar = within(screen.getByLabelText('Form folders'));
  fireEvent.click(toolbar.getByRole('button', { name: 'All Folders' }));
  fireEvent.click(toolbar.getByRole('button', { name: new RegExp(`Campaigns.*${folderId ? 1 : 0}`) }));
  const folderActions = within(document.querySelector('.wf-folder-manage'));
  expect(folderActions.getByRole('button', { name: 'Rename' })).toBeEnabled();
  expect(folderActions.getByRole('button', { name: 'Delete folder' })).toBeEnabled();
  expect(folderActions.queryByRole('button', { name: 'New form' })).toBeNull();
  const actions = emptyAction ? within(document.querySelector('.wf-library-empty')) : within(document.querySelector('.wf-page-actions'));
  committedViews.length = 0;
  committedViews.push('library');
  fireEvent.click(actions.getByRole('button', { name: 'New form' }));
  await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Form created'));
  const [, request] = fetchApiMock.mock.calls.find(([url, opts]) => url === '/api/forms' && opts?.method === 'POST');
  expect(JSON.parse(request.body)).toMatchObject({ scope: 'generic', folderId: 9 });
  if (routed) await waitFor(() => expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('/forms?form=202'));
  await waitFor(() => expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument());
  expect(committedViews).toEqual(['library', 'builder']);
  if (!routed) {
    fireEvent.click(builderActions().getByRole('checkbox', { name: 'Auto save this form' }));
    fireEvent.change(screen.getByDisplayValue('Name'), { target: { value: 'Full name' } });
    await waitFor(() => expect(screen.getByText('All changes saved')).toBeInTheDocument());
    expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument();
    fireEvent.click(builderActions().getByRole('checkbox', { name: 'Auto save this form' }));
    await waitFor(() => expect(fetchApiMock.mock.calls.some(([url, opts]) => url === '/api/forms/202' && opts?.method === 'PUT' && JSON.parse(opts.body).settings.autoSaveEnabled === false)).toBe(true));
  }
  const [nameField] = screen.getAllByDisplayValue(JSON.parse(request.body).name);
  fireEvent.change(nameField, { target: { value: 'Priya enquiry' } });
  committedViews.length = 0;
  committedViews.push('builder');
  fireEvent.click(builderActions().getByRole('button', { name: /^Save$/ }));
  if (shouldRetry) {
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Save failed'));
    expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument();
    fireEvent.click(builderActions().getByRole('button', { name: /^Save$/ }));
  }
  if (routed) await waitFor(() => expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent(/^\/forms$/));
  await waitFor(() => expect(document.querySelector('.wf-builder-shell')).toBeNull());
  expect(committedViews).toEqual(['builder', 'library']);
  expect(document.querySelector('.wf-folder-manage')).toHaveTextContent('Campaigns');
  const savedCard = screen.getByText('Priya enquiry').closest('.wf-library-card');
  expect(savedCard).toHaveTextContent('Folder: Campaigns');
  if (routed) expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent(/^\/forms$/);
  fireEvent.click(within(savedCard).getByRole('button', { name: 'Open builder' }));
  const reopenedName = await screen.findAllByDisplayValue('Priya enquiry');
  fireEvent.change(reopenedName[0], { target: { value: 'Priya enquiry updated' } });
  notifySuccess.mockClear();
  fireEvent.click(builderActions().getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Form saved'));
  expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument();
});

test.each(['generic', 'wellness', 'travel'])('creating outside a Generic folder keeps the builder open after Save (%s)', async (vertical) => {
  const committedViews = [];
  const recordView = () => {
    const view = document.querySelector('.wf-builder-shell') ? 'builder' : 'library';
    if (committedViews.at(-1) !== view) committedViews.push(view);
  };
  installFetchMock();
  const baseFetch = fetchApiMock.getMockImplementation();
  const scopeQuery = vertical === 'travel' ? '?scope=travel' : '';
  fetchApiMock.mockImplementation((url, opts) => {
    const method = opts?.method || 'GET';
    if (url === `/api/forms${scopeQuery}` && method === 'GET') return Promise.resolve([FORM_FIXTURE]);
    if (url === `/api/forms${scopeQuery}` && method === 'POST') return Promise.resolve({ ...FORM_FIXTURE, id: 202, ...JSON.parse(opts.body) });
    if (url === `/api/forms/202${scopeQuery}` && method === 'PUT') return Promise.resolve({ ...FORM_FIXTURE, id: 202, ...JSON.parse(opts.body) });
    return baseFetch(url, opts);
  });
  const page = <Profiler id="new-form" onRender={recordView}><AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical } }}><WebForms scope={vertical === 'travel' ? 'travel' : 'generic'} /></AuthContext.Provider></Profiler>;
  render(<MemoryRouter initialEntries={[vertical === 'travel' ? '/travel/forms' : '/forms']}>{page}<NavigationProbe /></MemoryRouter>);
  await screen.findByText('Brand intake');
  committedViews.length = 0;
  committedViews.push('library');
  fireEvent.click(screen.getByRole('button', { name: 'New form' }));
  await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Form created'));
  const [, request] = fetchApiMock.mock.calls.find(([url, opts]) => url === `/api/forms${scopeQuery}` && opts?.method === 'POST');
  expect(JSON.parse(request.body)).not.toHaveProperty('folderId');
  await waitFor(() => expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent('form=202'));
  await waitFor(() => expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument());
  if (vertical === 'generic') expect(committedViews).toEqual(['library', 'builder']);
  fireEvent.change(screen.getAllByDisplayValue(JSON.parse(request.body).name)[0], { target: { value: 'Priya enquiry' } });
  fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
  await waitFor(() => expect(notifySuccess).toHaveBeenCalledWith('Form saved'));
  expect(document.querySelector('.wf-builder-shell')).toBeInTheDocument();
});

async function openExistingFormPicker({ folderId = null, failMove = false, extraForms = [], moveResponse, routed = false } = {}) {
  installFetchMock({ ...FORM_FIXTURE, folderId });
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms' && (!opts?.method || opts.method === 'GET')) return Promise.resolve([{ ...FORM_FIXTURE, folderId }, ...extraForms]);
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }, { id: 10, name: 'Projects' }]);
    if (/^\/api\/forms\/\d+\/folder$/.test(url) && opts?.method === 'PUT') {
      if (moveResponse) return moveResponse(url);
      return failMove && url === '/api/forms/101/folder' ? Promise.reject(new Error('Move failed')) : Promise.resolve({});
    }
    return baseFetch(url, opts);
  });
  const page = <AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>;
  render(routed ? <MemoryRouter initialEntries={['/forms']}>{page}<NavigationProbe /></MemoryRouter> : page);
  await screen.findByText('Brand intake');
  expect(screen.queryByRole('button', { name: 'Add existing form' })).toBeNull();
  const toolbar = within(screen.getByLabelText('Form folders'));
  fireEvent.click(toolbar.getByRole('button', { name: 'All Folders' }));
  fireEvent.click(toolbar.getByRole('button', { name: /Campaigns.*0/ }));
  const emptyState = within(document.querySelector('.wf-library-empty'));
  expect(emptyState.getByRole('button', { name: 'New form' })).toBeEnabled();
  fireEvent.click(emptyState.getByRole('button', { name: 'Add existing form' }));
  return within(screen.getByRole('dialog', { name: 'Add existing form' }));
}

test.each([[null, false], [10, false], [null, true]])('an empty folder can add an existing form from folder %s (routed: %s)', async (folderId, routed) => {
  const picker = await openExistingFormPicker({ folderId, routed });
  expect(picker.getByRole('button', { name: 'Add to folder' })).toBeDisabled();
  fireEvent.click(picker.getByRole('checkbox', { name: 'Brand intake' }));
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (1)' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add existing form' })).toBeNull());
  expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/101/folder', { method: 'PUT', body: JSON.stringify({ folderId: 9 }) });
  expect(screen.getByText('Brand intake')).toBeInTheDocument();
  expect(screen.getByText('Folder: Campaigns')).toBeInTheDocument();
  expect(document.querySelector('.wf-folder-manage')).toHaveTextContent('Campaigns');
  expect(document.querySelector('.wf-builder-shell')).toBeNull();
  if (routed) expect(screen.getByTestId('navigation-probe-path')).toHaveTextContent(/^\/forms$/);
  expect(fetchApiMock.mock.calls.filter(([, opts]) => opts?.method && opts.method !== 'GET')).toHaveLength(1);
});

test.each(['Cancel', 'Escape'])('the existing form picker can close via %s without moving forms', async (action) => {
  const picker = await openExistingFormPicker();
  fireEvent.click(picker.getByRole('checkbox', { name: 'Brand intake' }));
  if (action === 'Escape') fireEvent.keyDown(picker.getByRole('checkbox'), { key: 'Escape' });
  else fireEvent.click(picker.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog', { name: 'Add existing form' })).toBeNull();
  expect(fetchApiMock).not.toHaveBeenCalledWith('/api/forms/101/folder', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Add existing form' }));
  expect(screen.getByRole('checkbox', { name: 'Brand intake' })).not.toBeChecked();
});

test('the existing form picker stays open and preserves the selection when moving fails', async () => {
  const picker = await openExistingFormPicker({ failMove: true });
  fireEvent.click(picker.getByRole('checkbox', { name: 'Brand intake' }));
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (1)' }));
  await waitFor(() => expect(notifyError).toHaveBeenCalledWith('Move failed'));
  expect(picker.getByRole('checkbox', { name: 'Brand intake' })).toBeChecked();
  expect(picker.getByRole('button', { name: 'Add to folder (1)' })).toBeEnabled();
  expect(screen.queryByText('Folder: Campaigns')).toBeNull();
});

test('the existing form picker adds multiple selected forms and leaves unchecked forms alone', async () => {
  const picker = await openExistingFormPicker({ extraForms: [
    { ...FORM_FIXTURE, id: 102, name: 'Priya enquiry', folderId: 10 },
    { ...FORM_FIXTURE, id: 103, name: 'Arjun enquiry', folderId: null },
  ] });
  fireEvent.click(picker.getByRole('checkbox', { name: 'Brand intake' }));
  fireEvent.click(picker.getByRole('checkbox', { name: 'Arjun enquiry' }));
  fireEvent.click(picker.getByRole('checkbox', { name: 'Arjun enquiry' }));
  fireEvent.click(picker.getByRole('checkbox', { name: 'Priya enquiry' }));
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (2)' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add existing form' })).toBeNull());
  for (const id of [101, 102]) expect(fetchApiMock).toHaveBeenCalledWith(`/api/forms/${id}/folder`, { method: 'PUT', body: JSON.stringify({ folderId: 9 }) });
  expect(fetchApiMock).not.toHaveBeenCalledWith('/api/forms/103/folder', expect.anything());
  expect(screen.getAllByText('Folder: Campaigns')).toHaveLength(2);
});

test('the existing form picker retains only failed forms for retry after a partial batch', async () => {
  const picker = await openExistingFormPicker({ failMove: true, extraForms: [{ ...FORM_FIXTURE, id: 102, name: 'Priya enquiry', folderId: null }] });
  fireEvent.click(picker.getByRole('checkbox', { name: 'Brand intake' }));
  fireEvent.click(picker.getByRole('checkbox', { name: 'Priya enquiry' }));
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (2)' }));
  await waitFor(() => expect(picker.queryByRole('checkbox', { name: 'Priya enquiry' })).toBeNull());
  expect(picker.getByRole('checkbox', { name: 'Brand intake' })).toBeChecked();
  expect(picker.getByRole('button', { name: 'Add to folder (1)' })).toBeEnabled();
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (1)' }));
  await waitFor(() => expect(fetchApiMock.mock.calls.filter(([url]) => url === '/api/forms/101/folder')).toHaveLength(2));
  expect(fetchApiMock.mock.calls.filter(([url]) => url === '/api/forms/102/folder')).toHaveLength(1);
});

test('the existing form picker prevents changes and dismissal while a batch is being added', async () => {
  let finishMove;
  const pendingMove = new Promise((resolve) => { finishMove = resolve; });
  const picker = await openExistingFormPicker({ moveResponse: () => pendingMove });
  const checkbox = picker.getByRole('checkbox', { name: 'Brand intake' });
  fireEvent.click(checkbox);
  fireEvent.click(picker.getByRole('button', { name: 'Add to folder (1)' }));
  expect(checkbox).toBeDisabled();
  expect(picker.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(picker.getByRole('button', { name: 'Adding...' })).toBeDisabled();
  fireEvent.keyDown(checkbox, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: 'Add existing form' })).toBeInTheDocument();
  await act(async () => { finishMove({}); });
  expect(screen.queryByRole('dialog', { name: 'Add existing form' })).toBeNull();
});

test.each([
  [false, 'Delete folder only'],
  [true, 'Delete folder and forms'],
])('folder deletion offers whether to delete its forms (%s)', async (deleteForms, actionLabel) => {
  installFetchMock({ ...FORM_FIXTURE, folderId: 9 });
  const baseFetch = fetchApiMock.getMockImplementation();
  fetchApiMock.mockImplementation((url, opts) => {
    if (url === '/api/forms/folders' && !opts) return Promise.resolve([{ id: 9, name: 'Campaigns' }]);
    if (url === '/api/forms/folders/9' && opts?.method === 'DELETE') return Promise.resolve({ success: true });
    return baseFetch(url, opts);
  });
  render(<AuthContext.Provider value={{ user: { userId: 1, role: 'ADMIN' }, tenant: { id: 14, vertical: 'generic' } }}><WebForms /></AuthContext.Provider>);
  await screen.findByText('Brand intake');
  const toolbar = within(document.querySelector('.wf-folder-toolbar'));
  fireEvent.click(toolbar.getByRole('button', { name: 'All Folders' }));
  fireEvent.click(await toolbar.findByRole('button', { name: /Campaigns.*1/ }));
  fireEvent.click(within(document.querySelector('.wf-folder-manage')).getByRole('button', { name: 'Delete folder' }));
  const dialog = screen.getByRole('dialog', { name: 'Delete folder?' });
  expect(dialog).toHaveTextContent('1 form');
  fireEvent.click(within(dialog).getByRole('button', { name: actionLabel }));
  await waitFor(() => expect(fetchApiMock).toHaveBeenCalledWith('/api/forms/folders/9', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ deleteForms }) })));
  if (deleteForms) {
    await waitFor(() => expect(screen.queryByText('Brand intake')).toBeNull());
  } else {
    expect(await screen.findByText('Brand intake')).toBeInTheDocument();
    expect(screen.queryByText('Folder: Campaigns')).toBeNull();
  }
});
