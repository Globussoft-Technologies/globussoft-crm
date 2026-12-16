export default function AutomationTemplateFields({ template, bindings = {}, onChange, enabled = true }) {
  const schema = template?.automationFields;
  if (!schema?.inputs?.length) return null;
  const change = (key, binding) => {
    const next = { ...bindings };
    if (binding) next[key] = binding;
    else delete next[key];
    onChange(next);
  };
  return <div className="wa-rule-form">
    <p>{template.body}</p>
    {schema.inputs.map(({ key, label, type, defaultLabel }) => {
      const binding = bindings[key];
      const automatic = /^body\d+$/.test(key);
      const source = binding?.source || (automatic ? '' : 'text');
      return <div key={key}>
        {type !== 'url' && <label className="wa-auto-field">{label}
          <select value={source} onChange={e => change(key, e.target.value ? { source: e.target.value, value: '' } : null)}>
            {automatic && <option value="">{defaultLabel ? defaultLabel + ' (default)' : 'Choose a value'}</option>}
            {schema.sources.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
            <option value="text">Fixed text</option>
          </select>
        </label>}
        {(type === 'url' || source === 'text') && <label className="wa-auto-field">
          {type === 'url' ? label : label + ' value'}
          <input type={type} required={enabled} value={binding?.value || ''} maxLength={type === 'url' ? 2048 : 1024}
            onChange={e => change(key, { source: 'text', value: e.target.value })} />
        </label>}
      </div>;
    })}
  </div>;
}
