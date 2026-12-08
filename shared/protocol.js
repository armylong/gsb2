// 前后端共享的协议常量与状态工具（纯 ESM，Node 服务与 Vite 客户端都可引用）

export const ROLE = {
  STAGE: 'stage',
  BACKSTAGE: 'backstage',
};

export const MSG = {
  HELLO: 'hello',
  WELCOME: 'welcome',
  // 后台 -> 服务
  DOC_COMMIT: 'doc:commit', // 整份讲稿确认推送
  PLAYBACK_COMMIT: 'playback:commit', // 播放状态确认（当前段/速度/播放开关）
  SEGMENT_GOTO: 'segment:goto', // 切段（上一段/下一段/跳段）
  SPEED_SET: 'speed:set', // 速度连续调节（节流后）
  PING: 'ping',
  // 服务 -> 客户端
  STATE_UPDATE: 'state:update', // 权威状态广播（带单调 revision）
  COMMIT_ACK: 'commit:ack', // 对后台某次确认的回执
  PONG: 'pong',
  PRESENCE: 'presence',
};

export const LIMITS = {
  speedMin: 0,
  speedMax: 260, // px / 秒
  defaultSpeed: 88,
  maxParagraphs: 80,
  maxParagraphLength: 20000,
  maxTitleLength: 200,
};

// 服务端权威状态形状：
// {
//   title: string,
//   paragraphs: Array<{ id: string, text: string }>,
//   currentId: string | null,
//   speed: number,        // 滚动速度 px/s
//   playing: boolean,
//   revision: number,      // 每次确认提交单调 +1
//   updatedAt: number,     // 服务端 Date.now()
// }

export function clampSpeed(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return LIMITS.defaultSpeed;
  return Math.min(LIMITS.speedMax, Math.max(LIMITS.speedMin, Math.round(n)));
}

export function normalizeDoc(doc) {
  const title = String(doc?.title ?? '').slice(0, LIMITS.maxTitleLength);
  const rawParas = Array.isArray(doc?.paragraphs) ? doc.paragraphs : [];
  const paragraphs = rawParas.slice(0, LIMITS.maxParagraphs).map((p, i) => {
    const id =
      typeof p?.id === 'string' && p.id.trim()
        ? p.id.trim().slice(0, 64)
        : `cue-${i + 1}`;
    const text = String(p?.text ?? '').slice(0, LIMITS.maxParagraphLength);
    return { id, text };
  });
  // id 去重
  const seen = new Set();
  for (const p of paragraphs) {
    if (seen.has(p.id)) p.id = `${p.id}-${seen.size + 1}`;
    seen.add(p.id);
  }
  return { title, paragraphs };
}

export function findParagraphIndex(state, id) {
  return state.paragraphs.findIndex((p) => p.id === id);
}

// 依据一次提交产生新的权威状态；revision 单调递增，客户端只接受更新的版本
export function nextRevision(state) {
  return (Number(state.revision) || 0) + 1;
}
