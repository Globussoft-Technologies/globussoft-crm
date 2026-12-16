import React, { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { fetchApi } from '../../utils/api';
import { DEFAULT_GENERIC_BILLING_CONFIG, parseGenericBillingConfig } from '../../utils/genericBillingConfig';
import { todayDateInput } from '../../utils/date';

const CATEGORIES = ['Building Rent', 'Electricity Bill', 'Employee Salary', 'Equipment Purchase', 'Marketing Expenses', 'Miscellaneous', 'Pantry', 'Product Purchase', 'Repair & Maintenance', 'Software/Tech Expenses', 'Stationery', 'Supplier Payment', 'Travel'];
const METHODS = ['cash', 'card', 'online', 'upi'];
const ADD_CATEGORY = '__add_category__';
const ADD_EXPENSE_TYPE = '__add_expense_type__';

export default function PublicExpenseForm() {
  const { token } = useParams();
  const [meta, setMeta] = useState(null);
  const [billingConfig, setBillingConfig] = useState(DEFAULT_GENERIC_BILLING_CONFIG);
  const [form, setForm] = useState({ title: '', recipientName: '', description: '', category: CATEGORIES[0], expenseTypeId: '', amount: '', expenseDate: '', billingNumber: '', referenceNumber: '', pdfFile: null, payment: { cash: '', card: '', online: '', upi: '' } });
  const [state, setState] = useState('loading');
  const [message, setMessage] = useState('');
  const [catalogDialog, setCatalogDialog] = useState(null);
  const [catalogName, setCatalogName] = useState('');

  useEffect(() => {
    fetchApi(`/api/expenses/public-form/${encodeURIComponent(token)}`, { silent: true })
      .then((data) => { setMeta(data); setBillingConfig(data.billingConfig ? parseGenericBillingConfig(data.billingConfig) : DEFAULT_GENERIC_BILLING_CONFIG); setForm((current) => ({ ...current, expenseTypeId: data.expenseTypes?.[0]?.id ? String(data.expenseTypes[0].id) : '' })); setState('ready'); })
      .catch((err) => { setMessage(err?.message || 'This expense link is expired or invalid.'); setState('error'); });
  }, [token]);

  const paymentTotal = useMemo(() => METHODS.reduce((sum, method) => sum + (Number(form.payment[method]) || 0), 0), [form.payment]);

  const openCatalogDialog = (kind) => {
    setCatalogName('');
    setCatalogDialog(kind);
  };

  const saveCatalogEntry = async (event) => {
    event.preventDefault();
    const trimmed = catalogName.trim();
    if (!trimmed) return;
    if (catalogDialog === 'category') {
      setForm((current) => ({ ...current, category: trimmed }));
      setCatalogDialog(null);
      return;
    }
    try {
      const created = await fetchApi(`/api/expenses/public-form/${encodeURIComponent(token)}/types`, {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setMeta((current) => ({ ...current, expenseTypes: [...(current?.expenseTypes || []).filter((type) => type.id !== created.id), created].sort((a, b) => a.name.localeCompare(b.name)) }));
      setForm((current) => ({ ...current, expenseTypeId: String(created.id) }));
      setCatalogDialog(null);
    } catch (err) {
      setMessage(err?.message || 'Unable to add expense type.');
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!form.expenseDate) { setMessage('Transaction date is required.'); return; }
    if (form.expenseDate > todayDateInput(meta?.timezone)) { setMessage('Transaction date cannot be in the future.'); return; }
    if (paymentTotal > 0 && Math.abs(paymentTotal - Number(form.amount)) > 0.01) { setMessage('Payment-method total must equal the amount.'); return; }
    try {
      let uploadedPdf = null;
      if (form.pdfFile) {
        const uploadBody = new FormData();
        uploadBody.append('document', form.pdfFile);
        uploadedPdf = await fetchApi(`/api/expenses/public-form/${encodeURIComponent(token)}/pdf`, { method: 'POST', body: uploadBody });
      }
      await fetchApi(`/api/expenses/public-form/${encodeURIComponent(token)}`, {
        method: 'POST',
        body: JSON.stringify({ title: form.title, recipientName: form.recipientName, description: form.description || null, category: form.category, expenseTypeId: Number(form.expenseTypeId), amount: Number(form.amount), expenseDate: form.expenseDate || null, billingNumber: form.billingNumber || null, referenceNumber: form.referenceNumber || null, includeGstInPdf: true, pdfUrl: uploadedPdf?.url || null, pdfFileName: uploadedPdf?.fileName || null, pdfMimeType: uploadedPdf?.mimeType || null, pdfSize: uploadedPdf?.size || null, notes: paymentTotal ? JSON.stringify({ payment: form.payment }) : null }),
      });
      setState('submitted');
      setMessage('Expense submitted successfully. It is pending admin approval.');
    } catch (err) { setMessage(err?.message || 'Unable to submit this expense.'); }
  };

  if (state === 'loading') return <main className="public-expense-page"><p>Loading expense form…</p></main>;
  if (state === 'error' || state === 'submitted') return <main className="public-expense-page"><section className="public-expense-card"><h1>{state === 'submitted' ? 'Expense submitted' : 'Expense link unavailable'}</h1><p>{message}</p></section></main>;

  return <main className="public-expense-page"><section className="public-expense-card">
    <h1>Submit an Expense</h1><p className="public-expense-muted">{meta.tenantName} · This link expires in 2 days.</p>
    <form onSubmit={submit} className="public-expense-form">
      <label>Title *<input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Enter expense title" /></label>
      <label>Recipient Name *<input required value={form.recipientName} onChange={(e) => setForm({ ...form, recipientName: e.target.value })} placeholder="Enter recipient name" /></label>
      <label>Description<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Enter description" /></label>
      {billingConfig.expenses.billingNumber && <label>Billing / Reference No.<input value={form.billingNumber} onChange={(e) => setForm({ ...form, billingNumber: e.target.value, referenceNumber: e.target.value })} placeholder="Enter billing or reference number" /></label>}
      <label>Category *<select required value={form.category} onChange={(e) => e.target.value === ADD_CATEGORY ? openCatalogDialog('category') : setForm({ ...form, category: e.target.value })}><option value={ADD_CATEGORY}>＋ Add Category</option>{CATEGORIES.map((category) => <option key={category}>{category}</option>)}{!CATEGORIES.includes(form.category) && <option value={form.category}>{form.category}</option>}</select></label>
      <label>Expense Type *<select required value={form.expenseTypeId} onChange={(e) => e.target.value === ADD_EXPENSE_TYPE ? openCatalogDialog('expenseType') : setForm({ ...form, expenseTypeId: e.target.value })}><option value={ADD_EXPENSE_TYPE}>＋ Add Expense Type</option><option value="">Select expense type</option>{meta.expenseTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}</select></label>
      <label>Amount *<input required type="number" min="0.01" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="Enter amount" /></label>
      <label>Transaction Date *<input required type="date" max={todayDateInput(meta?.timezone)} value={form.expenseDate} onChange={(e) => setForm({ ...form, expenseDate: e.target.value })} /></label>
      {billingConfig.expenses.uploadPdf && <label>Upload PDF<input type="file" accept="application/pdf,.pdf" onChange={(e) => setForm({ ...form, pdfFile: e.target.files?.[0] || null })} /></label>}
      <fieldset><legend>Payment Method</legend>{METHODS.map((method) => <label key={method}>{method.toUpperCase()}<input type="number" min="0" step="0.01" value={form.payment[method]} onChange={(e) => setForm({ ...form, payment: { ...form.payment, [method]: e.target.value } })} placeholder="0.00" /></label>)}</fieldset>
      {message && <p className="public-expense-error">{message}</p>}
      <button type="submit">Submit Expense</button>
    </form>
    {catalogDialog && <div role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCatalogDialog(null); }} style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'grid', placeItems: 'center', padding: '1rem', background: 'rgba(15, 23, 42, 0.45)' }}>
      <form role="dialog" aria-modal="true" aria-labelledby="public-expense-catalog-dialog-title" onSubmit={saveCatalogEntry} style={{ width: 'min(100%, 420px)', padding: '1.25rem', borderRadius: 14, background: '#fff', boxShadow: '0 20px 60px rgba(15, 23, 42, 0.25)' }}>
        <h2 id="public-expense-catalog-dialog-title" style={{ margin: 0, color: '#101828', fontSize: '1.1rem' }}>{catalogDialog === 'category' ? 'Add Category' : 'Add Expense Type'}</h2>
        <p style={{ margin: '0.5rem 0 1rem', color: '#667085', fontSize: '0.9rem' }}>Enter a name to use for this expense.</p>
        <input autoFocus required value={catalogName} onChange={(event) => setCatalogName(event.target.value)} placeholder={catalogDialog === 'category' ? 'e.g. Client Events' : 'Enter the expense type'} style={{ width: '100%', boxSizing: 'border-box', padding: '0.75rem', border: '1px solid #d0d5dd', borderRadius: 8, font: 'inherit' }} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', marginTop: '1rem' }}>
          <button type="button" onClick={() => setCatalogDialog(null)} style={{ padding: '0.65rem 1rem', border: '1px solid #d0d5dd', borderRadius: 8, background: '#fff', color: '#344054', cursor: 'pointer' }}>Cancel</button>
          <button type="submit" style={{ padding: '0.65rem 1rem', border: 0, borderRadius: 8, background: '#4f46e5', color: '#fff', cursor: 'pointer' }}>Add</button>
        </div>
      </form>
    </div>}
  </section></main>;
}
