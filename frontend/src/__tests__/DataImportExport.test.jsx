/**
 * DataImportExport.test.jsx - coverage for the unified CSV hub.
 *
 * This test pins the generic CRM behavior: on a non-wellness tenant, the
 * first dropdown option should be Leads and the toolbar must receive the
 * generic /api/csv/contacts/* endpoints rather than the wellness PHI routes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const toolbarSpy = vi.fn();
vi.mock('../components/wellness/CsvImportExportToolbar', () => ({
  default: (props) => {
    toolbarSpy(props);
    return (
      <div
        data-testid="toolbar"
        data-entity={props.entity}
        data-export={props.endpoints?.export || ''}
        data-template={props.endpoints?.template || ''}
      >
        {props.label}
      </div>
    );
  },
}));

import { AuthContext } from '../App';
import DataImportExport from '../pages/DataImportExport';

beforeEach(() => {
  toolbarSpy.mockReset();
});

function renderPage(tenant = { id: 1, vertical: 'generic' }) {
  const user = { userId: 1, name: 'Admin', email: 'admin@example.com', role: 'ADMIN' };
  return render(
    <AuthContext.Provider value={{ user, token: 'tk', tenant, loading: false }}>
      <DataImportExport />
    </AuthContext.Provider>,
  );
}

describe('<DataImportExport />', () => {
  it('exposes a stable page root for vertical-scoped shell spacing', () => {
    const { container } = renderPage();
    expect(container.firstElementChild).toHaveClass('data-import-export-page');
  });

  it('offers only Leads while using the established contacts CSV endpoints for a generic tenant', () => {
    renderPage();

    const heading = screen.getByRole('heading', { name: /Import \/ Export Data/i });
    expect(heading).toBeInTheDocument();
    expect(heading.closest('header')).not.toHaveClass('glass');
    expect(heading).toHaveStyle({ fontSize: '1.25rem' });
    expect(heading.closest('.crm-page-header__intro').firstElementChild).toHaveStyle({ width: '36px', height: '36px' });
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.getByTestId('toolbar')).toHaveTextContent('Leads');
    expect(screen.getByTestId('toolbar')).toHaveAttribute('data-entity', 'contacts');
    expect(screen.getByTestId('toolbar')).toHaveAttribute('data-export', '/api/csv/contacts/export.csv');
    expect(screen.getByTestId('toolbar')).toHaveAttribute('data-template', '/api/csv/contacts/template.csv');
    expect(toolbarSpy).toHaveBeenCalled();
    expect(toolbarSpy.mock.calls.at(-1)[0].formats).toEqual(['csv', 'xlsx']);
    expect(toolbarSpy.mock.calls.at(-1)[0].genericLeadWizard).toBe(true);
    expect(toolbarSpy.mock.calls.at(-1)[0].genericCrm).toBe(true);
    expect(toolbarSpy.mock.calls.at(-1)[0].portalGenericDialogs).toBe(true);
    expect(toolbarSpy.mock.calls.at(-1)[0].importActionLabel).toBe('Import');
    expect(toolbarSpy.mock.calls.at(-1)[0].downloadBaseName).toBe('leads');
    expect(toolbarSpy.mock.calls.at(-1)[0].opaqueModal).toBe(true);
  });

  it('keeps generic import and export guidance inside the dataset description panel', () => {
    renderPage();

    const description = screen.getByTestId('dataset-description');
    expect(description).toHaveTextContent('CRM lead directory');
    expect(description).not.toHaveTextContent(/contact/i);
    expect(description).toHaveTextContent('Export CSV');
    expect(description).toHaveTextContent('Import CSV');
    expect(description).toHaveTextContent('upserts');
    expect(description).toHaveTextContent('Errors surface row-by-row');
    expect(screen.queryByTestId('workflow-guidance')).not.toBeInTheDocument();
  });

  it('switches to the wellness patient dataset for a wellness tenant', () => {
    renderPage({ id: 2, vertical: 'wellness' });

    const heading = screen.getByRole('heading', { name: /Template Import \/ Export/i });
    expect(heading).toBeInTheDocument();
    expect(heading.closest('header')).toHaveClass('glass');
    expect(heading).toHaveStyle({ fontSize: '1.5rem' });
    expect(heading.closest('.crm-page-header__intro').firstElementChild).toHaveStyle({ width: '48px', height: '48px' });
    expect(screen.getByTestId('wellness-template-guidance')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Patients' })).toBeInTheDocument();
    expect(screen.getByTestId('toolbar')).toHaveAttribute('data-entity', 'customers');
    expect(screen.getByTestId('toolbar')).toHaveTextContent('Patients');
    expect(screen.getByTestId('workflow-guidance')).toHaveTextContent('How the template flow works');
    expect(screen.getByTestId('dataset-description')).not.toHaveTextContent('upserts');
    expect(toolbarSpy).toHaveBeenCalled();

    const props = toolbarSpy.mock.calls.at(-1)[0];
    expect(props.formats).toEqual(['csv', 'xlsx']);
    expect(props.portalGenericDialogs).toBe(false);
    expect(props.importActionLabel).toBeUndefined();
  });

  it('does not apply generic-only Leads styling or copy to a travel tenant', () => {
    renderPage({ id: 3, vertical: 'travel' });

    const heading = screen.getByRole('heading', { name: /Import \/ Export Data/i });
    expect(heading.closest('header')).toHaveClass('glass');
    expect(screen.getByRole('option', { name: 'Contacts' })).toBeInTheDocument();
    expect(screen.getByTestId('dataset-description')).toHaveTextContent('CRM contact directory');
    expect(screen.getByTestId('dataset-description')).not.toHaveTextContent('upserts');
    expect(screen.getByTestId('workflow-guidance')).toHaveTextContent('How it works');

    const props = toolbarSpy.mock.calls.at(-1)[0];
    expect(props.downloadBaseName).toBeUndefined();
    expect(props.opaqueModal).toBe(false);
    expect(props.portalGenericDialogs).toBe(false);
    expect(props.importActionLabel).toBeUndefined();
  });
});
