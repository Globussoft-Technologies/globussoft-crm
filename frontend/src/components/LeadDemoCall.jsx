import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { openWebSim } from '../utils/webSim';
import { fetchApi } from '../utils/api';
import { createPortal } from 'react-dom';
import { ChevronDown, Phone, PhoneOff } from 'lucide-react';
import { CallOrb, Analysis, Report, Transcript } from './DemoCallViews';
import Modal from './ui/Modal';
import './LeadDemoCall.css';

export default function LeadDemoCall({ campaigns, notify }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const ringRef = useRef(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    const rects = ringRef.current.querySelectorAll('rect');
    if (typeof ResizeObserver === 'undefined') return;
    // Explicit SVG geometry also updates in Firefox when the toolbar reflows.
    function sizeRing(width, height) {
      for (const rect of rects) {
        rect.style.width = `${Math.max(0, width - 2)}px`;
        rect.style.height = `${Math.max(0, height - 2)}px`;
      }
    }
    sizeRing(button.offsetWidth, button.offsetHeight);
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.borderBoxSize?.[0];
      sizeRing(box?.inlineSize ?? button.offsetWidth, box?.blockSize ?? button.offsetHeight);
    });
    observer.observe(button, { box: 'border-box' });
    const bulkDial = button.parentElement.querySelector('.lead-workspace-dial:not(.lead-demo-trigger)');
    if (!bulkDial) return () => observer.disconnect();
    const matchWidth = new ResizeObserver(([entry]) => {
      const width = entry.borderBoxSize?.[0]?.inlineSize || bulkDial.offsetWidth;
      if (width) button.style.setProperty('--demo-dial-width', width + 'px');
    });
    matchWidth.observe(bulkDial, { box: 'border-box' });
    return () => {
      observer.disconnect();
      matchWidth.disconnect();
    };
  }, []);
  function close() {
    setOpen(false);
  }
  // The shared modal restores focus. Keep Tab inside this dialog while it is open.
  function trapTab(event) {
    if (event.key !== 'Tab') return;
    const dialog = event.currentTarget.querySelector('[role="dialog"]');
    const controls = dialog.querySelectorAll('button:enabled, select:enabled, input:enabled, [tabindex="0"]');
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  return <>
    <button ref={buttonRef} type="button" className="lead-workspace-dial lead-demo-trigger" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
      <span className="fill" aria-hidden="true"></span>
      <span className="ping" aria-hidden="true"></span>
      <svg ref={ringRef} className="ring" aria-hidden="true" focusable="false">
        <rect className="trk" x="1" y="1" rx="6" ry="6" fill="none" strokeWidth="2"/>
        <rect className="seg c1" x="1" y="1" rx="6" ry="6" pathLength="100" fill="none" stroke="#4B4BD8" strokeOpacity=".25" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="38 62"/>
        <rect className="seg c2" x="1" y="1" rx="6" ry="6" pathLength="100" fill="none" stroke="#4B4BD8" strokeOpacity=".55" strokeWidth="3"   strokeLinecap="round" strokeDasharray="24 76"/>
        <rect className="seg c3" x="1" y="1" rx="6" ry="6" pathLength="100" fill="none" stroke="#4B4BD8"                    strokeWidth="3.5" strokeLinecap="round" strokeDasharray="10 90"/>
      </svg>
      <span className="in">
        <svg className="ph" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>
        </svg>
        Demo call
      </span>
    </button>
    {open && createPortal(<div className="lead-demo-layer" onKeyDown={trapTab}>
      <DemoSession {...{ campaigns, notify, close }} />
    </div>, document.body)}
  </>;
}

function DemoSession({ campaigns, notify, close }) {
  const [selection, setSelection] = useState('');
  const [phase, setPhase] = useState('idle');
  const [messages, setMessages] = useState([]);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [review, setReview] = useState(null);
  const active = useRef(null);
  const heading = useRef(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const dialog = heading.current.closest('[role="dialog"]');
    if (phase !== 'live' && (phase !== 'analysing' || error)) dialog.children[1].scrollTop = 0;
    if (!dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true });
  }, [phase, error]);
  const idle = phase === 'idle';
  const done = phase === 'done';
  const analysing = phase === 'analysing';
  const selected = campaigns.length === 1 ? campaigns[0] : campaigns.find(item => String(item.id) === selection);
  const ready = Boolean(selected);
  const displayedCampaign = idle ? selected : active.current?.campaign;

  function reset() {
    const call = active.current;
    active.current = null;
    clearInterval(call?.clock);
    clearTimeout(call?.poll);
    clearTimeout(call?.deadline);
    call?.request?.abort();
    call?.stop?.();
  }
  useEffect(() => reset, []);

  function fail(message) {
    reset();
    setPhase('idle');
    setError(message);
    notify?.error(message);
  }

  async function analyse(call) {
    setError('');
    setPhase('analysing');
    const request = new AbortController();
    call.request = request;
    call.deadline = setTimeout(() => {
      request.abort();
      clearTimeout(call.poll);
      setError('timeout');
    }, 60000);
    async function check() {
      try {
        if (!call.saved) {
          await call.save();
          call.saved = true;
        }
        if (request.signal.aborted) return;
        const result = await fetchApi('/api/callified/web-sim/' + call.id + '/review', { signal: request.signal });
        if (request.signal.aborted) return;
        if (Array.isArray(result.transcript) && result.transcript.length) setMessages(result.transcript);
        if (Number.isFinite(result.duration_s)) setSeconds(Math.round(result.duration_s));
        setReview(result);
        if (result.pending) {
          call.poll = setTimeout(check, 3000);
          return;
        }
        clearTimeout(call.deadline);
      } catch (err) {
        if (request.signal.aborted) return;
        clearTimeout(call.deadline);
        setError(err.message || 'failed');
      }
    }
    await check();
  }

  function start() {
    const call = { campaign: selected };
    active.current = call;
    setError('');
    setSeconds(0);
    setMessages([]);
    setPhase('calling');
    try {
      call.stop = openWebSim({ campaignId: Number(selected.id) }, {
        live(started) {
          call.started = new Date(started);
          setPhase('live');
          call.clock = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
        },
        transcript: setMessages,
        error: fail,
        end(id, elapsed, save, connected) {
          clearInterval(call.clock);
          if (active.current !== call || !connected) {
            save().catch(() => notify?.error('Could not save the demo.'));
            if (active.current === call) fail('The demo could not connect. Try again.');
            return;
          }
          setSeconds(elapsed);
          call.id = id;
          call.save = save;
          analyse(call);
        },
      });
    } catch (err) { fail(err.message); }
  }

  const title = phase === 'live' ? 'Call in progress' : phase === 'calling' ? 'Calling…'
    : ready ? 'Ready to call' : 'No campaign selected';
  const time = [Math.floor(seconds / 60), seconds % 60].map(part => String(part).padStart(2, '0')).join(':');
  return <Modal open destructive onClose={close} className="lead-demo-dialog"
        contentStyle={{ padding: 24, minHeight: 0 }}
        footer={done && <>
          <button className="demo-pill primary" onClick={() => { reset(); setMessages([]); setReview(null); setSeconds(0); setPhase('idle'); }}>Call again</button>
        </>}
        style={{ width: 580, minWidth: 0, maxWidth: 'calc(100vw - 32px)', maxHeight: 'min(852px, 90dvh)', borderRadius: 24, boxShadow: '0 30px 80px rgba(20,20,43,.45)' }}
        title={<span ref={heading} className="lead-demo-heading"><i><Phone aria-hidden="true" /></i><span>Demo call<small aria-live="polite">{done ? 'Here is how the call went.' : analysing ? 'Hang tight while we review the call.' : 'Try your AI agent with a live test call.'}</small></span></span>}>
        {!done && !analysing && <fieldset disabled={!idle} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <label className="lead-demo-field">Campaign
          {idle && campaigns.length > 1 ? <span><select className="input-field" value={selected ? selection : ''} onChange={event => setSelection(event.target.value)}>
            <option value="">Choose a campaign</option>
            {campaigns.map(item => <option key={item.id} value={item.id}>{item.name || `Campaign ${item.id}`}</option>)}
          </select><ChevronDown size={16} aria-hidden="true" /></span> :
            <output>{displayedCampaign ? displayedCampaign.name || `Campaign ${displayedCampaign.id}` : 'No campaigns available'}</output>}
        </label>
        </fieldset>}
        {!done && !analysing && <>
        <CallOrb phase={phase} />
        <div className="lead-demo-status" role="status" aria-live="polite">
          <strong>{title}</strong>
          <p>{error || (idle ? (ready ? 'Press Call to start a live test call with this campaign.' : campaigns.length ? 'Choose a campaign to get started.' : 'A Callified campaign is required to start a demo.') : phase === 'live' ? <><i aria-hidden="true" />{time}<i aria-hidden="true" /></> : 'Connecting to the AI agent…')}</p>
        </div>
        <div className="lead-demo-actions">
          <button type="button" disabled={!idle || !ready} onClick={start}><Phone size={18} aria-hidden="true" />Call</button>
          <button type="button" disabled={idle} onClick={() => { if (phase === 'calling') { reset(); setPhase('idle'); } else active.current.stop(); }}><PhoneOff size={18} aria-hidden="true" />End</button>
        </div>
        </>}
        {analysing && <Analysis error={error} retry={() => analyse(active.current)} setPhase={setPhase}
          id={active.current.id} seconds={seconds} review={review} hasMessages={!!messages.length} />}
        {done && <Report review={review} seconds={seconds} id={active.current.id} started={active.current.started}
          campaign={active.current.campaign.name} />}
        <Transcript messages={messages} text={review?.transcript} done={done} />
      </Modal>;
}
