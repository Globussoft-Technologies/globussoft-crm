export default function ReminderTime({ value, timezone, onChange }) {
  return <label className="wa-auto-field">
    <span>Send time ({timezone || 'UTC'})</span>
    <input type="time" required value={value ?? '09:00'} onChange={event => onChange(event.target.value)} />
  </label>;
}
