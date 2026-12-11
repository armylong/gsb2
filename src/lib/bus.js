import { CHANNEL_NAME, EVENT, STORAGE_KEY } from './protocol.js';

// Transport between the host console and visitor pages.
//
// The live path is BroadcastChannel; localStorage holds the latest snapshot
// so a visitor tab that opens after the host started still joins the current
// round. It is written on publish and read once at startup — never polled.
//
// `lag` deliberately delays incoming messages, which is how the local replay
// harness reproduces a slow network without changing payloads. Every message
// is scheduled independently: a burst of three publishes must not serialise
// into three consecutive lag waits.
export function createBus({ onSnapshot, onAnswer, lag = 0 } = {}) {
  const handlers = { onSnapshot, onAnswer };
  const timers = new Set();
  let closed = false;

  let channel = null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch {
    channel = null;
  }

  function dispatch(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.type === EVENT.SNAPSHOT) handlers.onSnapshot?.(payload);
    else if (payload.type === EVENT.ANSWER) handlers.onAnswer?.(payload);
  }

  function receive(payload) {
    if (!lag) {
      dispatch(payload);
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) dispatch(payload);
    }, lag);
    timers.add(timer);
  }

  if (channel) {
    channel.addEventListener('message', (message) => receive(message.data));
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        receive(JSON.parse(event.newValue));
      } catch {
        // ignore malformed cross-tab payloads
      }
    });
  }

  function publish(snapshot) {
    if (!snapshot) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
      // storage may be unavailable (private mode); the channel still works
    }
    channel?.postMessage(snapshot);
  }

  function publishAnswer(answer) {
    channel?.postMessage(answer);
  }

  function readLatest() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  return {
    supported: !!channel,
    publish,
    publishAnswer,
    readLatest,
    pending: () => timers.size,
    setLag: (next) => {
      lag = Math.max(0, Number(next) || 0);
    },
    close: () => {
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      channel?.close();
    },
  };
}
