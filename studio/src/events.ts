import { useEffect, useRef } from 'react';
import { mockMode } from './api';

export function useClassEvents(
  classId: string | undefined,
  invalidate: () => void,
  recheckSession: () => void,
) {
  const callbacks = useRef({ invalidate, recheckSession });
  useEffect(() => {
    callbacks.current = { invalidate, recheckSession };
  }, [invalidate, recheckSession]);
  useEffect(() => {
    if (!classId || mockMode) return;
    let socket: WebSocket | undefined;
    let retry: number | undefined;
    let debounce: number | undefined;
    let stopped = false;
    let delay = 1_000;
    function refresh() {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => callbacks.current.invalidate(), 150);
    }
    function connect() {
      const url = new URL('/api/v1/events', location.origin);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url, 'classwidget.v1');
      socket.addEventListener('open', () => {
        if (!stopped) socket?.send(JSON.stringify({ type: 'subscribe', classIds: [classId] }));
      });
      socket.addEventListener('message', (event) => {
        if (stopped || typeof event.data !== 'string') return;
        let message: { type?: string; classId?: string };
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message?.type === 'subscribed') {
          delay = 1_000;
          refresh();
          return;
        }
        if (
          message?.type === 'subscription.error' ||
          (message?.type === 'class.accessRevoked' && message.classId === classId)
        ) {
          callbacks.current.recheckSession();
          return;
        }
        if (
          message?.classId === classId &&
          (message.type === 'class.changed' || message.type === 'devices.changed')
        )
          refresh();
      });
      socket.addEventListener('close', (event) => {
        if (stopped) return;
        if (event.code === 4401 || event.code === 4403) {
          callbacks.current.recheckSession();
          return;
        }
        retry = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 30_000);
      });
    }
    connect();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      window.clearTimeout(debounce);
      socket?.close();
    };
  }, [classId]);
}
