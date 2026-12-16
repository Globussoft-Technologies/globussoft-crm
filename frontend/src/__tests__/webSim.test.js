import { expect, it, vi } from 'vitest';
import { fetchApi } from '../utils/api';
import { openWebSim } from '../utils/webSim';

vi.mock('../utils/api', () => ({ fetchApi: vi.fn() }));

it('streams PCM, plays and clears the greeting, preserves repeated lines and stops once', async () => {
  const track = { stop: vi.fn() };
  const node = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn() };
  const frames = [];
  let socket;
  const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: async () => ({ getTracks: () => [track] }),
  } });
  vi.stubGlobal('AudioContext', class {
    sampleRate = 8000;
    currentTime = 0;
    async resume() {}
    async close() {}
    createScriptProcessor() { return node; }
    createMediaStreamSource() { return node; }
    createBufferSource() { return node; }
    createBuffer() { return { copyToChannel: vi.fn(), duration: 1 }; }
  });
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1;
    readyState = 1;
    constructor() { socket = this; }
    send(data) { frames.push(JSON.parse(data)); }
    close() { this.onclose(); }
  });
  fetchApi.mockResolvedValueOnce({ stream_sid: 'demo', callId: 8, media_stream_url: 'wss://example.test' });
  const handlers = { live: vi.fn(), transcript: vi.fn(), end: vi.fn(), error: vi.fn() };
  try {
    const stop = openWebSim({ campaignId: 2 }, handlers);
    await vi.waitFor(() => expect(socket).toBeDefined());
    socket.onopen();
    expect(frames[0]).toEqual({ event: 'start', start: { stream_sid: 'demo' } });
    node.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0, -1]) } });
    expect(frames[1].media.payload).toBe('AAAAgA==');
    socket.onmessage({ data: JSON.stringify(frames[1]) });
    expect(node.start).toHaveBeenCalled();
    socket.onmessage({ data: '{"type":"clear"}' });
    expect(node.stop).toHaveBeenCalled();
    for (let i = 0; i < 2; i++) socket.onmessage({ data: '{"type":"transcript","role":"user","text":"Hello"}' });
    expect(handlers.transcript.mock.lastCall[0]).toHaveLength(2);
    stop();
    expect(frames[2]).toEqual({ event: 'stop' });
    expect(handlers.end).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    if (devices) Object.defineProperty(navigator, 'mediaDevices', devices);
    else delete navigator.mediaDevices;
  }
});
