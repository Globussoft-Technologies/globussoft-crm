import { fetchApi } from './api';
import { base64ToPcmFloat32, resampleTo8k } from './callifiedAgentBridge';

export function encodePcm(samples) {
  const bytes = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((sample, index) => {
    bytes.setInt16(index * 2, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true);
  });
  return btoa(String.fromCharCode(...new Uint8Array(bytes.buffer)));
}

export function openWebSim(selection, handlers) {
  let context;
  try {
    context = new AudioContext({ sampleRate: 8000 });
  } catch {
    context = new AudioContext();
  }
  const playback = new Set();
  const messages = [];
  let stream, socket, session, processor, started, timeout;
  let next = 0;
  let stopped = false;
  let elapsed = 0;

  function clear() {
    for (const source of playback) source.stop();
    playback.clear();
    next = 0;
  }

  function receive({ data }) {
    if (stopped) return;
    const frame = JSON.parse(data);
    if (frame.type === 'clear') return clear();
    if (frame.type === 'transcript' && ['agent', 'user'].includes(frame.role) && typeof frame.text === 'string') {
      messages.push({ role: frame.role, text: frame.text });
      handlers.transcript([...messages]);
    }
    if (frame.event !== 'media') return;
    const samples = base64ToPcmFloat32(frame.media.payload);
    if (!samples.length) return;
    const buffer = context.createBuffer(1, samples.length, 8000);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => playback.delete(source);
    playback.add(source);
    next = Math.max(context.currentTime, next);
    source.start(next);
    next += buffer.duration;
  }

  function save() {
    return fetchApi('/api/callified/web-sim/' + session.callId + '/end', {
      method: 'POST', body: JSON.stringify({ messages, connected: !!started, duration: elapsed }),
    });
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    elapsed = started ? Math.floor((Date.now() - started) / 1000) : 0;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event: 'stop' }));
    socket?.close();
    processor?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
    clear();
    context.close().catch(() => {});
    if (session) handlers.end(session.callId, elapsed, save, !!started);
  }

  async function connect() {
    await context.resume();
    if (stopped) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
    if (stopped) return stream.getTracks().forEach(track => track.stop());
    session = await fetchApi('/api/callified/web-sim', { method: 'POST', body: JSON.stringify(selection) });
    if (stopped) return save();
    socket = new WebSocket(session.media_stream_url);
    timeout = setTimeout(stop, 20000);
    socket.onmessage = event => {
      try { receive(event); } catch { stop(); }
    };
    socket.onclose = stop;
    socket.onerror = stop;
    function beginAudio() {
      if (stopped) return;
      clearTimeout(timeout);
      socket.send(JSON.stringify({ event: 'start', start: { stream_sid: session.stream_sid } }));
      // Web Audio resamples microphone input to the context's 8 kHz clock.
      processor = context.createScriptProcessor(512, 1, 1);
      processor.onaudioprocess = event => {
        if (socket.readyState !== WebSocket.OPEN || stopped) return;
        const payload = encodePcm(resampleTo8k(event.inputBuffer.getChannelData(0), context.sampleRate));
        socket.send(JSON.stringify({ event: 'media', media: { payload } }));
      };
      context.createMediaStreamSource(stream).connect(processor);
      processor.connect(context.destination);
      started = Date.now();
      handlers.live(started);
    }
    socket.onopen = () => {
      try { beginAudio(); } catch { stop(); }
    };
  }
  connect().catch(error => {
    if (stopped) return;
    stop();
    if (!session) handlers.error(error.message);
  });
  return stop;
}
