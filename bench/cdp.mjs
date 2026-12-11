// Minimal CDP client over Node 22's built-in WebSocket. No dependencies.
// One browser process, one page target, flattened sessions.

export class CDP {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = () => reject(new Error("CDP websocket failed: " + this.url));
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
      }
    };
    return this;
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const promise = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    return promise;
  }

  on(method, fn) {
    const list = this.handlers.get(method) || [];
    list.push(fn);
    this.handlers.set(method, list);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

export async function connectToPage(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  if (!page) throw new Error("no page target on port " + port);
  const cdp = await new CDP(page.webSocketDebuggerUrl).connect();
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: page.id, flatten: true });
  return { cdp, sessionId, page };
}

// Evaluates an expression in the page. Throws on page exceptions so bench
// mistakes are loud, never silently recorded as data.
export async function evalJS(cdp, sessionId, expression, { awaitPromise = false } = {}) {
  const res = await cdp.send(
    "Runtime.evaluate",
    { expression, returnByValue: true, awaitPromise, includeCommandLineAPI: false },
    sessionId,
  );
  if (res.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
    throw new Error("page exception: " + desc);
  }
  return res.result.value;
}

// Dispatches a full key press (rawKeyDown + char + keyUp). Returns the Node
// wall-clock time immediately before each dispatch, which the bench compares
// against the page's echo time. We cannot rely on event.timeStamp: Chrome
// rewrites it to the delivery time whenever the renderer is blocked, so a key
// that arrives during a long task would otherwise look instantaneous.
export function dispatchKey(cdp, sessionId, ch, { nodeClock } = {}, options = {}) {
  const upper = ch.toUpperCase();
  const isLetter = /[A-Z]/.test(upper);
  const isDigit = /[0-9]/.test(ch);
  const code = isLetter ? "Key" + upper : isDigit ? "Digit" + ch : "Unknown";
  const vk = isLetter ? upper.charCodeAt(0) : isDigit ? ch.charCodeAt(0) : 0;
  const raw = {
    key: ch,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    text: ch,
    unmodifiedText: ch,
    autoRepeat: false,
    isKeypad: false,
    isSystemKey: false,
    ...options,
  };
  // Default to epoch ms: the page's timeOrigin is epoch ms, so send time can be
  // converted to page-relative time exactly, with no cross-process clock
  // alignment and no drift.
  const sentAt = (nodeClock || Date.now)();
  // Fire the three dispatches in order without awaiting: awaiting would
  // serialize us behind the very block we are trying to measure, so later
  // keys of a burst could never land inside the same long task.
  const chain = [
    cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...raw }, sessionId),
    cdp.send("Input.dispatchKeyEvent", { type: "char", ...raw }, sessionId),
    cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...raw }, sessionId),
  ];
  return { ch, sentAt, done: Promise.all(chain) };
}

export async function dispatchMouseClick(cdp, sessionId, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 }, sessionId);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 }, sessionId);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
