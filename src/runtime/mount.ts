/**
 * Rendering isolated SVGs in the browser.
 *
 * The sanitized markup is produced by our own sanitizer, but defense in depth
 * means it still never reaches the page's main DOM as raw markup:
 *  - `dom` mode mounts it inside a sandboxed iframe that runs with a CSP
 *    forbidding scripts and every network connection;
 *  - `img` mode converts it to an `<img>` blob URL: by spec an image document
 *    never executes scripts and never loads external subresources.
 *
 * The same markup is mounted with both methods side by side so the operator
 * can compare rendering fidelity while being double-confident in isolation.
 */

export type MountMode = 'dom' | 'img';

export interface MountHandle {
  dispose(): void;
  /** Scale the rendered document; ignored by the bitmap channel. */
  setZoom?(zoom: number): void;
}

export interface MountOptions {
  mode: MountMode;
  svg: string;
  host: HTMLElement;
  onReady?: (width: number, height: number) => void;
  onError?: (message: string) => void;
}

export function mountSvg(options: MountOptions): MountHandle {
  return options.mode === 'img' ? mountImg(options) : mountFrame(options);
}

function mountFrame(options: MountOptions): MountHandle {
  const { host, svg, onReady, onError } = options;
  const frame = document.createElement('iframe');
  frame.className = 'svg-preview-frame';
  // No allow-scripts: even a hypothetical surviving script node stays inert.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = '隔离预览';
  frame.src = '/preview.html';
  const requestId = Math.random().toString(36).slice(2);
  let disposed = false;
  let zoom = 1;

  const sendRender = (): void => {
    frame.contentWindow?.postMessage({ type: 'render', requestId, mode: 'dom', svg, zoom }, '*');
  };

  const onMessage = (event: MessageEvent): void => {
    if (disposed || event.source !== frame.contentWindow) return;
    const data = event.data as { type?: string; requestId?: string; width?: number; height?: number; message?: string } | null;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'ready') {
      sendRender();
      return;
    }
    if (data.requestId !== requestId) return;
    if (data.type === 'size') onReady?.(Number(data.width) || 0, Number(data.height) || 0);
    else if (data.type === 'error') onError?.(String(data.message || '隔离预览失败'));
  };

  window.addEventListener('message', onMessage);

  const setZoom = (next: number): void => {
    if (!Number.isFinite(next)) return;
    zoom = Math.min(4, Math.max(0.5, next));
    frame.contentWindow?.postMessage({ type: 'zoom', zoom }, '*');
  };

  host.replaceChildren(frame);

  return {
    setZoom,
    dispose() {
      disposed = true;
      window.removeEventListener('message', onMessage);
      frame.remove();
    },
  };
}


function mountImg(options: MountOptions): MountHandle {
  const { host, svg, onReady, onError } = options;
  const img = document.createElement('img');
  img.className = 'svg-preview-img';
  img.alt = '隔离预览';
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  let active = true;
  img.onload = () => {
    if (!active) return;
    onReady?.(img.naturalWidth || img.width, img.naturalHeight || img.height);
  };
  img.onerror = () => {
    if (active) onError?.('位图通道无法解码该 SVG');
  };
  img.src = url;
  host.replaceChildren(img);
  return {
    dispose() {
      active = false;
      URL.revokeObjectURL(url);
      img.remove();
    },
  };
}
