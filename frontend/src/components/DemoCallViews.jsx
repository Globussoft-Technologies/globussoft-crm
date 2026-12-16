import { useEffect, useState, useRef } from 'react';
import {
  AlertCircle, Calendar, Check, Clock, FileText, Frown, Globe, Info, LoaderCircle,
  Megaphone, Meh, Pause, Phone, Play, RotateCw, Smile, Sparkle, Star, User, X,
} from 'lucide-react';
import { getAuthToken } from '../utils/api';
import { crmRecordingUrl, recordingNeedsCrmAuth } from '../utils/callified';

function duration(seconds) {
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + String(seconds % 60).padStart(2, '0') + 's';
}

export function CallOrb({ phase }) {
  return <div className="lead-demo-stage" data-phase={phase} aria-hidden="true">
    <svg viewBox="0 0 260 260" fill="none" stroke="currentColor" strokeLinecap="round">
      <circle className="outer" cx="130" cy="130" r="122" strokeWidth="3.5" strokeDasharray="0.1 12" opacity=".6"/>
      <circle className="middle reverse" cx="130" cy="130" r="105" strokeWidth="2.5" strokeDasharray="0.1 8" opacity=".45"/>
      <circle className="inner" cx="130" cy="130" r="90" strokeWidth="1.8" strokeDasharray="46 12 6 12" opacity=".4"/>
      <circle cx="130" cy="130" r="78" opacity=".18"/>
      <g className="middle" fill="currentColor"><circle cx="130" cy="8" r="6"/><circle cx="130" cy="8" r="11" opacity=".18"/></g>
      <g className="outer reverse"><circle cx="130" cy="251" r="4" fill="currentColor" opacity=".7"/></g>
    </svg>
    <i/><i/><i/><span><Phone size={56}/></span>
  </div>;
}

export function Analysis({ error, retry, setPhase, id, seconds, review, hasMessages }) {
  const steps = ['Fetching the recording', 'Transcribing the conversation', 'Scoring the call'];
  const available = [review?.recording_url, hasMessages || review?.transcript?.length,
    review?.quality_score != null && review.summary];
  const [active, setActive] = useState(0);
  const finished = active === steps.length;
  const canAdvance = Boolean(available[active] || (review && !review.pending));
  useEffect(() => {
    if (error || !canAdvance) return;
    // Callified can return all three results together. Give each check its own frame.
    const timer = setTimeout(() => {
      if (finished) setPhase('done');
      else setActive(step => step + 1);
    }, 550);
    return () => clearTimeout(timer);
  }, [active, canAdvance, error, finished, setPhase]);
  return <section className="demo-analysis">
    {error ? <AlertCircle size={64} aria-hidden="true"/> : <div className="demo-loader" aria-hidden="true">
      <svg viewBox="0 0 120 120" fill="none" strokeWidth="6">
        <circle cx="60" cy="60" r="54" stroke="#e4e4ee"/>
        <path d="M60 6a54 54 0 0 1 54 54" stroke="currentColor" strokeLinecap="round"/>
      </svg>
      <svg viewBox="0 0 120 120" fill="none"><circle cx="60" cy="60" r="40" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeDasharray=".1 9" opacity=".55"/></svg>
      <Sparkle size={34}/>
    </div>}
    <div role="status" aria-live="polite">
      <strong>{error ? "We couldn't finish analysing this call" : <>Analysing your call<span aria-hidden="true"><i/><i/><i/></span></>}</strong>
      <p>{error ? 'You can try again, or close this window.' : 'This usually takes a few seconds.'}</p>
      <small>Call #{id} · {duration(seconds)}</small>
    </div>
    {error ? <button className="demo-pill" onClick={retry}>Retry</button> :
      <ol>{steps.map((step, index) => {
        const complete = index < active && Boolean(available[index]);
        return <li key={step} aria-current={index === active ? 'step' : undefined} className={complete ? 'complete' : ''}>
          <i aria-hidden="true">{complete ? <Check size={13} strokeWidth={3.4}/> : index === active && <LoaderCircle size={14} strokeWidth={3.5}/>}</i>{step}
          {index < active && !complete && <small>Unavailable</small>}
        </li>;
      })}</ol>}
  </section>;
}

export function Transcript({ messages, text, done }) {
  if (!done || (!messages.length && !(typeof text === 'string' && text.trim()))) return null;
  return <section className="lead-demo-transcript">
    <header>Transcript
      {!!messages.length && <span>{messages.length} {messages.length === 1 ? 'message' : 'messages'}</span>}
    </header>
    <div className="demo-lines">
      {!messages.length ? text : messages.map(({ role, text: line }, index) => {
        const user = role === 'user';
        const Avatar = user ? User : Sparkle;
        return <div key={index} data-user={user}>
          <i aria-hidden="true"><Avatar size={17}/></i>
          <p><b>{user ? 'USER' : 'AI'}</b>{line}</p>
        </div>;
      })}
    </div>
  </section>;
}

const verdicts = {
  interested: 'qualified', qualified: 'qualified', hot: 'qualified', appointment_booked: 'qualified',
  junk: 'junk', not_interested: 'junk', wrong_number: 'junk', spam: 'junk', invalid: 'junk',
};

function human(value) {
  return String(value).replace(/_/g, ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
}

function languageName(code) {
  try {
    return new Intl.DisplayNames([navigator.language], { type: 'language' }).of(code.replaceAll('_', '-'));
  } catch { return human(code); }
}

function Verdict({ status, reason }) {
  const kind = verdicts[String(status).toLowerCase()] || 'neutral';
  const Icon = kind === 'qualified' ? Check : kind === 'junk' ? X : Info;
  const fallback = kind === 'qualified' ? 'Confirmed their interest and agreed to an appointment.'
    : kind === 'junk' ? 'Not a genuine inquiry. Safe to remove from your pipeline.' : '';
  return <section className={'demo-verdict ' + kind}>
    <i aria-hidden="true"><Icon size={34} strokeWidth={3}/></i>
    <div><small>LEAD VERDICT</small><strong>{kind === 'neutral' ? human(status) : human(kind) + ' lead'}</strong>{reason || fallback}</div>
  </section>;
}

export function Report({ review, seconds, started, campaign, id }) {
  const { quality_score: score, call_outcome: outcome, what_went_wrong: wrong } = review;
  const mood = review.sentiment?.toLowerCase();
  const Face = mood === 'positive' ? Smile : mood === 'negative' ? Frown : Meh;
  const clean = !wrong?.trim() || /^nothing went wrong/i.test(wrong.trim());
  return <div className="lead-demo-report">
    {review.lead_status && <Verdict status={review.lead_status} reason={review.lead_reason || review.reason}/>}
    <div className="demo-meta">
      <b>Call #{id}</b>
      {campaign && <span><Megaphone/>{campaign}</span>}
      {started && <span><Clock/>{started.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
      <span><Phone/>{duration(seconds)}</span>
      {review.language && <span className="language"><Globe/>{languageName(review.language)}</span>}
    </div>
    <div className="demo-tiles">
      {score != null && <section><small>SCORE</small><strong>{score}<small>/5</small></strong>
        <div aria-hidden="true">{[1,2,3,4,5].map(n => <Star key={n} size={18} fill={n <= Number(score) ? '#f5b301' : 'none'} color="#e08a00"/>)}</div>
      </section>}
      {mood && <section className="sentiment" data-mood={mood}><small>SENTIMENT</small><div><i><Face/></i>{human(mood)}</div></section>}
      {outcome && <section className="outcome"><small>OUTCOME</small><div><i><Calendar/></i>{human(outcome)}</div></section>}
    </div>
    {review.summary && <article><strong><i><FileText/></i>Summary</strong>{review.summary}</article>}
    {review.what_went_well && <article className="good"><i><Check/></i><div><strong>What went well</strong>{review.what_went_well}</div></article>}
    {wrong != null && <article className={clean ? 'good' : 'bad'}><i>{clean ? <Check/> : '!'}</i>
      <div><strong>{clean ? 'Nothing went wrong' : 'What went wrong'}</strong>{clean ? wrong.replace(/^\s*nothing went wrong[.!]?\s*/i, '') : wrong}</div>
    </article>}
    {review.recording_url && <Recording key={review.recording_url} url={review.recording_url} seconds={seconds} waveform={review.waveform}/>}
  </div>;
}

function clock(time) {
  return Math.floor(time / 60) + ':' + String(Math.floor(time % 60)).padStart(2, '0');
}

function Recording({ url, seconds, waveform }) {
  const audio = useRef(null);
  const [position, setPosition] = useState(0);
  const [length, setLength] = useState(seconds);
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState('loading');
  const [retry, setRetry] = useState(0);
  const loading = status === 'loading';
  const failed = status === 'failed';
  useEffect(() => {
    const player = audio.current;
    const source = crmRecordingUrl(url);
    const controller = new AbortController();
    let blobUrl;
    let timer;
    let retries = 0;
    function fail() {
      if (!controller.signal.aborted) {
        setPlaying(false);
        setStatus('failed');
      }
    }
    async function load() {
      if (!recordingNeedsCrmAuth(source)) {
        player.src = source;
        return;
      }
      const response = await fetch(source, { cache: 'no-store', signal: controller.signal, headers: { Authorization: 'Bearer ' + getAuthToken() } });
      if (controller.signal.aborted) return;
      // The review can arrive before the recording is available in storage.
      if (response.status === 404 && retries < 60) {
        retries++;
        timer = setTimeout(() => load().catch(fail), 2000);
        return;
      }
      if (!response.ok) throw new Error('Recording unavailable');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      blobUrl = URL.createObjectURL(blob);
      player.src = blobUrl;
    }
    // The review may already contain a playable public OCI URL even when
    // the CRM proxy cannot locate the stored recording.
    const direct = /^https:\/\/objectstorage\.ap-mumbai-1\.oraclecloud\.com\/n\/[^/]+\/b\/callified-live-media\/o\/recordings\//i.test(url);
    let probeTimer;
    function stopProbe() {
      clearTimeout(probeTimer);
    }
    function ready() {
      if (!player.hasAttribute('src')) return;
      stopProbe();
      probing = false;
      setStatus('ready');
    }
    function fallback() {
      if (!probing) return fail();
      probing = false;
      stopProbe();
      player.removeAttribute('src');
      load().catch(fail);
    }
    let probing = direct;
    player.addEventListener('canplay', ready);
    player.addEventListener('error', fallback);
    if (direct) {
      probeTimer = setTimeout(fallback, 5000);
      player.src = url;
    } else {
      load().catch(fail);
    }
    return () => {
      player.removeEventListener('canplay', ready);
      player.removeEventListener('error', fallback);
      stopProbe();
      clearTimeout(timer);
      controller.abort();
      player.pause();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [url, retry]);
  return <div className="demo-recording">
    <audio ref={audio} preload="auto" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
      onLoadedMetadata={event => { if (Number.isFinite(event.currentTarget.duration)) setLength(event.currentTarget.duration); }}
      onEnded={() => { audio.current.currentTime = 0; setPlaying(false); setPosition(0); }}/>
    <button disabled={loading} aria-label={loading ? 'Loading recording' : failed ? 'Retry recording' : playing ? 'Pause recording' : 'Play recording'} onClick={() => {
      if (failed) {
        setStatus('loading');
        setPosition(0);
        setRetry(value => value + 1);
      } else if (playing) audio.current.pause();
      else audio.current.play().catch(() => { setPlaying(false); setStatus('failed'); });
    }}>{loading ? <LoaderCircle/> : failed ? <RotateCw/> : playing ? <Pause/> : <Play/>}</button>
    <div>
      <header>Call recording <span>{clock(position)} / {clock(length)}</span></header>
      {loading && <small role="status">Preparing recording…</small>}
      {failed && <small role="alert">Recording unavailable. Click to retry.</small>}
      <div className="demo-wave">
        {Array.from({ length: 48 }, (_, index) => {
          const level = waveform?.[Math.floor(index * waveform.length / 48)] ?? Math.abs(Math.sin(index * 7) * Math.cos(index / 4));
          return <i key={index} style={{ height: 6 + Math.min(1, Math.abs(level)) * 18, background: index * length < position * 48 ? '#9ba3ff' : undefined }}/>;
        })}
        <input type="range" disabled={loading || failed} aria-label="Seek recording" min="0" max={length} step="0.1" value={position}
          onChange={event => { audio.current.currentTime = Number(event.target.value); setPosition(audio.current.currentTime); }}/>
      </div>
    </div>
  </div>;
}
