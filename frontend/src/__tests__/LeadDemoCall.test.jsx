import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import LeadDemoCall from '../components/LeadDemoCall';
import { Analysis, CallOrb, Report, Transcript } from '../components/DemoCallViews';

it('offers only retry after an analysis failure', () => {
  const retry = vi.fn();
  render(<Analysis id={8} seconds={30} error="timeout" retry={retry} />);
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  expect(retry).toHaveBeenCalledOnce();
});

it('plays, seeks and resets the recording', () => {
  const { container, unmount } = render(<Report id={8} seconds={24} review={{ recording_url: 'https://example.test/demo.wav' }} />);
  const audio = container.querySelector('audio');
  audio.play = vi.fn().mockResolvedValue();
  audio.pause = vi.fn();
  fireEvent.click(screen.getByLabelText('Play recording'));
  expect(audio.play).toHaveBeenCalledOnce();
  fireEvent.play(audio);
  fireEvent.change(screen.getByRole('slider'), { target: { value: '12' } });
  expect(audio.currentTime).toBe(12);
  expect(container.querySelectorAll('.demo-wave i')).toHaveLength(48);
  fireEvent.click(screen.getByLabelText('Pause recording'));
  expect(audio.pause).toHaveBeenCalledOnce();
  fireEvent.ended(audio);
  expect(screen.getByText('0:00 / 0:24')).toBeTruthy();
  unmount();
});

it('renders the three orbit layers and only completes available analysis steps', () => {
  const { container, rerender } = render(<CallOrb phase="calling" />);
  expect(container.querySelectorAll('circle[stroke-dasharray]')).toHaveLength(3);
  vi.useFakeTimers();
  try {
    const setPhase = vi.fn();
    const review = { recording_url: 'audio', quality_score: 0, summary: 'Complete' };
    rerender(<Analysis review={{ pending: true }} hasMessages seconds={65} id={1} setPhase={setPhase} />);
    act(() => vi.advanceTimersByTime(3000));
    expect(container.querySelectorAll('.complete')).toHaveLength(0);
    rerender(<Analysis review={review} hasMessages seconds={65} id={1} setPhase={setPhase} />);
    for (const count of [1, 2, 3]) {
      act(() => vi.advanceTimersByTime(550));
      expect(container.querySelectorAll('.complete')).toHaveLength(count);
      expect(setPhase).not.toHaveBeenCalled();
    }
    act(() => vi.advanceTimersByTime(550));
    expect(setPhase).toHaveBeenCalledWith('done');
  } finally {
    vi.useRealTimers();
  }
});

it.each([['interested', 'Qualified lead', 5], ['wrong_number', 'Junk lead', 3]])('formats %s results', (lead_status, title, quality_score) => {
  const { container } = render(<Report id={1} seconds={23} review={{ lead_status, quality_score, language: 'en', sentiment: 'positive', call_outcome: 'appointment_booked', what_went_wrong: '' }} />);
  for (const label of [title, 'English', 'Positive', 'Appointment booked', '23s', 'Nothing went wrong']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(container.querySelectorAll('svg[fill="#f5b301"]')).toHaveLength(quality_score);
});

it('follows new transcript lines during calls and analysis only', () => {
  const line = { role: 'agent', text: 'Hello' };
  const { container, rerender } = render(<Transcript live messages={[line]} />);
  const lines = container.querySelector('.demo-lines');
  Object.defineProperty(lines, 'scrollHeight', { value: 420 });
  rerender(<Transcript live messages={[line, line]} />);
  expect(lines.scrollTop).toBe(420);
  lines.scrollTop = 0;
  rerender(<Transcript analysing messages={[line, line, line]} />);
  expect(lines.scrollTop).toBe(420);
  lines.scrollTop = 0;
  rerender(<Transcript messages={[line, line, line]} />);
  expect(lines.scrollTop).toBe(0);
});

it('preserves repeated lines in the preview', () => {
  render(<Transcript analysing messages={Array(2).fill({ role: 'agent', text: 'Hello' })} />);
  expect(screen.getAllByText('Hello')).toHaveLength(2);
  expect(screen.getByText('2 messages')).toBeTruthy();
});

it('resizes the comet and track with the button and releases its observer', () => {
  let resize;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  try {
    const { unmount } = render(<LeadDemoCall campaigns={[]} />);
    const rects = screen.getByRole('button', { name: 'Demo call' }).querySelectorAll('rect');
    expect(rects).toHaveLength(4);
    for (const width of [112, 184]) {
      resize([{ borderBoxSize: [{ inlineSize: width, blockSize: 36 }] }]);
      for (const rect of rects) {
        expect(rect.style.width).toBe(`${width - 2}px`);
        expect(rect.style.height).toBe('34px');
      }
    }
    unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('requires only a campaign and closes only from the header', () => {
  render(<LeadDemoCall campaigns={[{ id: 42, name: 'Consultations' }]} />);
  const trigger = screen.getByRole('button', { name: 'Demo call' });
  fireEvent.click(trigger);
  const dialog = within(screen.getByRole('dialog'));
  const select = dialog.getByRole('combobox', { name: 'Campaign' });
  expect(dialog.getByRole('button', { name: 'Call' }).disabled).toBe(true);
  expect(dialog.queryByRole('combobox', { name: 'Lead' })).toBeNull();
  fireEvent.change(select, { target: { value: '42' } });
  expect(dialog.getByRole('button', { name: 'Call' }).disabled).toBe(false);
  fireEvent.keyDown(select, { key: 'Escape' });
  fireEvent.click(screen.getByRole('dialog').parentElement);
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(dialog.getByRole('button', { name: 'Close dialog' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(trigger);
  expect(screen.getByRole('combobox', { name: 'Campaign' }).value).toBe('');
});
