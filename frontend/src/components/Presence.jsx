import React, { useState, useEffect, useContext } from 'react';
import { io } from 'socket.io-client';
import { AuthContext } from '../App';

const CURSOR_TTL_MS = 30_000;

export default function Presence() {
  const { user, token } = useContext(AuthContext);
  const [cursors, setCursors] = useState({});

  useEffect(() => {
    if (!user || !token) return;
    
    const socket = io('/', {
      auth: { token },
      reconnection: false, // prevent spamming reconnect errors
      timeout: 5000,
    });
    
    socket.on('connect_error', () => { /* silently ignore — nginx may not proxy socket.io */ });
    socket.on('error', () => { /* silently ignore */ });

    socket.on('connect', () => {
      // Drop stale pointers from a previous socket lifecycle (including the
      // React StrictMode setup/cleanup cycle), then join authenticated tenant
      // presence. The server ignores these display fields and supplies the
      // trusted name from the user record after validating the socket token.
      setCursors({});
      socket.emit('join_presence', { userId: user.id, name: user.name || 'Anonymous' });
    });

    socket.on('cursor_update', (data) => {
      setCursors(prev => ({ ...prev, [data.id]: { ...data, lastSeenAt: Date.now() } }));
    });

    socket.on('user_left', (id) => {
      setCursors(prev => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    });

    let throttleTimer;
    const staleCursorTimer = setInterval(() => {
      const staleBefore = Date.now() - CURSOR_TTL_MS;
      setCursors((current) => {
        const fresh = Object.fromEntries(
          Object.entries(current).filter(([, cursor]) => cursor.lastSeenAt >= staleBefore),
        );
        return Object.keys(fresh).length === Object.keys(current).length ? current : fresh;
      });
    }, 5_000);
    const handleMouseMove = (e) => {
      // Throttle mousemove emissions to 30ms (~30fps) for performance scaling
      if (throttleTimer) return;
      if (!socket.connected) return; // only emit when connected
      
      const rx = e.clientX / window.innerWidth;
      const ry = e.clientY / window.innerHeight;
      
      socket.emit('mouse_move', { rx, ry });
      
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
      }, 30);
    };

    window.addEventListener('mousemove', handleMouseMove);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      if(throttleTimer) clearTimeout(throttleTimer);
      clearInterval(staleCursorTimer);
      socket.disconnect();
    };
  }, [user, token]);

  return (
    <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: 999999 }}>
      {Object.values(cursors).map(c => {
        const left = c.rx * window.innerWidth;
        const top = c.ry * window.innerHeight;
        return (
          <div key={c.id} style={{ position: 'absolute', left, top, transition: 'all 0.1s linear' }}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill={c.color} xmlns="http://www.w3.org/2000/svg" style={{ transform: 'rotate(-20deg) translate(-2px, -2px)', filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.5))' }}>
              <path d="M4 4L20 10.6667L12 12M4 4L10.6667 20L12 12M4 4Z" stroke="white" strokeWidth="1.5" strokeLinejoin="round"/>
            </svg>
            <div style={{ background: c.color, color: '#fff', fontSize: '0.75rem', fontWeight: 'bold', padding: '0.2rem 0.6rem', borderRadius: '12px', marginTop: '0.5rem', marginLeft: '0.5rem', whiteSpace: 'nowrap', boxShadow: '0 4px 6px rgba(0,0,0,0.3)' }}>
              {c.name}
            </div>
          </div>
        );
      })}
    </div>
  );
}
