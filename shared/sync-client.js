// 浏览器侧 WebSocket 客户端：自动重连 + 重连后由服务端 welcome 全量快照恢复。
// 仅依赖原生 WebSocket，台前与后台共用；不含任何编辑器代码。

export function resolveWsUrl() {
  const params = new URLSearchParams(window.location.search);
  const explicit = params.get('ws');
  if (explicit) return explicit;
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${window.location.host}/ws`;
  }
  // file:// 冷开时的兜底地址（本地服务默认端口）
  const port = window.__PROMPTER_WS_PORT__ || 8787;
  return `ws://127.0.0.1:${port}/ws`;
}

export function createSyncClient({ role, url, onMessage, onStatus }) {
  let ws = null;
  let stopped = false;
  let retry = 0;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let heartbeatTimer = null;
  let lastMessageAt = Date.now();

  const setStatus = (status, detail) => {
    onStatus?.(status, detail);
  };

  function clearTimers() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(400 * 2 ** retry, 4000) + Math.floor(Math.random() * 150);
    retry += 1;
    setStatus('reconnecting', { delayMs: delay, attempt: retry });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function armWatchdog() {
    if (watchdogTimer) clearInterval(watchdogTimer);
    // 应用层心跳：5s 内没有任何服务端消息（含 pong）就判定连接已死，主动重连
    watchdogTimer = setInterval(() => {
      if (Date.now() - lastMessageAt > 5000) {
        try {
          ws?.close();
        } catch {
          /* noop */
        }
      }
    }, 1000);
  }

  function connect() {
    if (stopped) return;
    setStatus('connecting');
    lastMessageAt = Date.now();
    let socket;
    try {
      socket = new WebSocket(url);
    } catch (err) {
      scheduleReconnect();
      return;
    }
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket) return; // 已被更新的连接取代
      retry = 0;
      lastMessageAt = Date.now();
      setStatus('connected');
      send({ type: 'hello', role, clientId: clientIdRef.id, at: Date.now() });
      armWatchdog();
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = setInterval(() => {
        send({ type: 'ping', at: Date.now() });
      }, 2000);
    });

    socket.addEventListener('message', (event) => {
      if (ws !== socket) return;
      lastMessageAt = Date.now();
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      onMessage?.(message, { recvAt: performance.now(), wallAt: Date.now() });
    });

    socket.addEventListener('close', () => {
      // 旧连接（例如 forceReconnect 主动替换）的关闭事件不再触发重连
      if (ws !== socket) return;
      if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      setStatus('disconnected');
      scheduleReconnect();
    });

    socket.addEventListener('error', () => {
      // close 事件会紧随其后触发重连
      try {
        if (ws === socket) socket.close();
      } catch {
        /* noop */
      }
    });
  }

  const clientIdRef = {
    id: `${role}-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`,
  };

  function send(message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
      return true;
    }
    return false;
  }

  function forceReconnect() {
    retry = 0;
    clearTimers();
    try {
      ws?.close();
    } catch {
      /* noop */
    }
    // close 回调里也会调度；这里直接补一次，保证测试可控
    connect();
  }

  function close() {
    stopped = true;
    clearTimers();
    try {
      ws?.close();
    } catch {
      /* noop */
    }
  }

  connect();

  return { send, close, forceReconnect, get clientId() { return clientIdRef.id; } };
}
