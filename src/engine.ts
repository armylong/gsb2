import {
  KEYS,
  readJSON,
  writeJSON,
  mutateJSON,
  listDocKeys,
  lockKeyForDoc,
  clearAll,
  uid,
  appendLog,
  clearLogs,
  readDraft,
  writeDraft,
  clearDraft,
  cloneLines,
  seedDocs,
} from './storage';
import type {
  OutlineDoc,
  OutlineLine,
  LockState,
  PresenceEntry,
  RequestState,
  ContestState,
  Snapshot,
  Role,
  RecoveryNotice,
  LogLevel,
} from './types';

const TICK_MS = 250;
const PRESENCE_TTL = 3500;
const CRASHED_TTL = 30000;
const REQUEST_TTL = 45000;
const DEFAULT_LEASE = 6000;
const MIN_LEASE = 3000;
const MAX_LEASE = 30000;
const CONTEST_DELAY = 1500;
const LETTERS = ['A', 'B', 'C', 'D', 'E'];

export class CollabEngine {
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private snap: Snapshot | null = null;
  private onStorage = (): void => this.rebuild();
  private onUnload = (): void => this.handleUnload();

  readonly tabId = uid('tab');
  tabName: string;
  letter: string;
  crashed = false;
  leaseMs = DEFAULT_LEASE;
  currentDocId: string;

  private buffers: Record<string, OutlineLine[]> = {};
  private draftDirty: Record<string, boolean> = {};
  private bases: Record<string, number> = {};
  private contestArmedAt: number | null = null;
  private delayedSaving = false;
  private recoveryNotice: RecoveryNotice | null = null;
  private expiredWarned = new Set<string>();
  private logs = appendLog('system', '本窗口已就绪，正在读取共享状态…');

  constructor() {
    this.ensureSeeded();
    this.letter = this.claimLetter();
    this.tabName = `窗口 ${this.letter}`;
    const params = new URLSearchParams(location.search);
    const docs = this.readAllDocs();
    const requested = params.get('doc');
    this.currentDocId =
      requested && docs.some((d) => d.id === requested) ? requested : (docs[0]?.id ?? '');
    this.writePresence();
    window.addEventListener('storage', this.onStorage);
    window.addEventListener('beforeunload', this.onUnload);
    this.timer = window.setInterval(() => this.tick(), TICK_MS);
    this.rebuild();
  }

  // ---------- 订阅 ----------

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  getSnapshot = (): Snapshot => {
    if (!this.snap) this.rebuild();
    return this.snap!;
  };

  private notify(): void {
    this.rebuild();
  }

  private log(level: LogLevel, text: string): void {
    this.logs = appendLog(level, text);
  }

  // ---------- 初始化 / 文档 ----------

  private ensureSeeded(): void {
    if (!readJSON<{ at: number }>(KEYS.seed)) seedDocs();
  }

  private readAllDocs(): OutlineDoc[] {
    return listDocKeys()
      .map((k) => readJSON<OutlineDoc>(k))
      .filter((d): d is OutlineDoc => d !== null)
      .sort((a, b) => {
        if (!!a.isPractice !== !!b.isPractice) return a.isPractice ? 1 : -1;
        return a.id.localeCompare(b.id);
      });
  }

  private readDoc(): OutlineDoc | null {
    return readJSON<OutlineDoc>(KEYS.docs(this.currentDocId));
  }

  private claimLetter(): string {
    const now = Date.now();
    let picked = '?';
    mutateJSON<Record<string, PresenceEntry>>(KEYS.presence, (prev) => {
      const map = prev ?? {};
      for (const [id, e] of Object.entries(map)) {
        const ttl = e.crashed ? CRASHED_TTL : PRESENCE_TTL;
        if (now - e.seenAt > ttl) delete map[id];
      }
      const used = new Set(Object.values(map).map((e) => e.letter));
      picked = LETTERS.find((l) => !used.has(l)) ?? String.fromCharCode(65 + Math.floor(Math.random() * 26));
      map[this.tabId] = {
        tabId: this.tabId,
        name: `窗口 ${picked}`,
        letter: picked,
        seenAt: now,
        crashed: false,
        currentDoc: this.currentDocId ?? null,
      };
      return map;
    });
    return picked;
  }

  private writePresence(): void {
    const now = Date.now();
    mutateJSON<Record<string, PresenceEntry>>(KEYS.presence, (prev) => {
      const map = prev ?? {};
      for (const [id, e] of Object.entries(map)) {
        if (id === this.tabId) continue;
        const ttl = e.crashed ? CRASHED_TTL : PRESENCE_TTL;
        if (now - e.seenAt > ttl) delete map[id];
      }
      map[this.tabId] = {
        tabId: this.tabId,
        name: this.tabName,
        letter: this.letter,
        seenAt: now,
        crashed: this.crashed,
        currentDoc: this.currentDocId,
      };
      return map;
    });
  }

  // ---------- 主循环 ----------

  private tick(): void {
    if (this.crashed) return;
    const now = Date.now();

    this.writePresence();
    this.maintainLock(now);
    this.maintainRequest(now);
    this.maintainContest(now);
    this.autoTakeIdleLock(now);
    this.notify();
  }

  /** 打开同一份提纲的第一个窗口：锁空闲且没有待处理的交接申请/抢锁演练时，自动取得执笔权 */
  private autoTakeIdleLock(now: number): void {
    if (this.contestArmedAt !== null) return;
    const contest = readJSON<ContestState>(KEYS.contest);
    if (contest && contest.docId === this.currentDocId && now <= contest.fireAt + 2000) return;
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (lock) return;
    const pending = readJSON<RequestState>(KEYS.request(this.currentDocId));
    if (pending && now - pending.createdAt <= REQUEST_TTL) return;
    this.acquireLock('第一个打开本提纲，自动取得执笔权');
  }

  private maintainLock(now: number): void {
    // 遍历全部提纲：自己持有的锁续租，其它过期的锁负责释放
    for (const docKey of listDocKeys()) {
      const lockKey = lockKeyForDoc(docKey);
      const lock = readJSON<LockState>(lockKey);
      if (!lock) continue;

      if (lock.holderTabId === this.tabId) {
        if (now - lock.heartbeatAt >= 900) {
          mutateJSON<LockState>(lockKey, (prev) =>
            prev && prev.holderTabId === this.tabId
              ? { ...prev, heartbeatAt: now, leaseMs: this.leaseMs, holderName: this.tabName }
              : prev,
          );
        }
        continue;
      }

      if (now - lock.heartbeatAt > lock.leaseMs) {
        // 不自动删除过期锁：保留它并把剩余租约显示为 0，等待方显式点“接手”后才易主
        if (!this.expiredWarned.has(lockKey)) {
          this.expiredWarned.add(lockKey);
          const doc = readJSON<OutlineDoc>(docKey);
          this.log(
            'warn',
            `「${lock.holderName}」对「${doc?.name ?? '某提纲'}」的心跳已超过租约，可在该提纲上接手执笔权`,
          );
        }
      } else {
        this.expiredWarned.delete(lockKey);
      }
    }
  }

  private maintainRequest(now: number): void {
    const key = KEYS.request(this.currentDocId);
    const req = readJSON<RequestState>(key);
    if (!req) return;
    if (now - req.createdAt > REQUEST_TTL) {
      mutateJSON<RequestState>(key, (prev) => (prev && prev.id === req.id ? null : prev));
      this.log('info', '一条交接申请因长时间未处理已自动作废');
      return;
    }
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (req.fromTabId === this.tabId && !lock) {
      mutateJSON<RequestState>(key, (prev) => (prev && prev.id === req.id ? null : prev));
      this.acquireLock('等待的交接已完成（或执笔位本就空闲），自动取得执笔权');
    }
  }

  private maintainContest(now: number): void {
    const contest = readJSON<ContestState>(KEYS.contest);
    if (!contest) {
      if (this.contestArmedAt !== null) this.contestArmedAt = null;
      return;
    }
    // 无论当前查看哪份提纲，都负责清理过期的演练标记
    if (now > contest.fireAt + 2000) {
      mutateJSON<ContestState>(KEYS.contest, (prev) =>
        prev && prev.docId === contest.docId && prev.startedAt === contest.startedAt ? null : prev,
      );
      this.contestArmedAt = null;
      return;
    }
    if (contest.docId !== this.currentDocId) return;
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    const iAmHolder = lock?.holderTabId === this.tabId;
    if (this.contestArmedAt === null) {
      this.contestArmedAt = now;
      this.log('info', `同时接手演练：本窗口将在 ${(CONTEST_DELAY / 1000).toFixed(1)} 秒后参与抢锁`);
    }
    if (now >= contest.fireAt) {
      this.contestArmedAt = null;
      if (iAmHolder) {
        mutateJSON<LockState>(KEYS.lock(this.currentDocId), (prev) =>
          prev && prev.holderTabId === this.tabId ? null : prev,
        );
        this.log('system', '演练中：本窗口先让出执笔权，立刻与另一方同时重新抢锁');
      }
      this.acquireLock('同时接手演练的抢锁结果');
    }
  }

  // ---------- 锁动作 ----------

  acquireLock(reason: string): boolean {
    if (this.crashed) {
      this.log('warn', '本窗口处于“已关闭”状态，请先恢复连接再操作');
      this.notify();
      return false;
    }
    const key = KEYS.lock(this.currentDocId);
    const now = Date.now();
    let ok = false;
    let failDetail = '';
    mutateJSON<LockState>(key, (prev) => {
      if (prev && prev.holderTabId !== this.tabId && now - prev.heartbeatAt <= prev.leaseMs) {
        const remain = Math.ceil((prev.leaseMs - (now - prev.heartbeatAt)) / 1000);
        failDetail = `执笔权仍在「${prev.holderName}」手中（租约还剩约 ${remain} 秒）`;
        return prev;
      }
      const doc = this.readDoc();
      ok = true;
      return {
        holderTabId: this.tabId,
        holderName: this.tabName,
        baseVersion: doc?.version ?? 1,
        leaseMs: this.leaseMs,
        heartbeatAt: now,
        acquiredAt: now,
      } satisfies LockState;
    });
    if (ok) {
      this.afterAcquired(reason);
    } else {
      this.log('warn', `接手失败：${failDetail}`);
    }
    this.notify();
    return ok;
  }

  private afterAcquired(reason: string): void {
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    const doc = this.readDoc();
    if (doc && lock) {
      this.buffers[doc.id] = cloneLines(doc.lines);
      this.bases[doc.id] = lock.baseVersion;
      this.draftDirty[doc.id] = false;
      const hadDraft = readDraft(doc.id, this.tabId) !== null;
      this.log('success', `已取得「${doc.name}」的执笔权，从正式版本 v${lock.baseVersion} 开始写（${reason}）`);
      if (hadDraft) {
        this.log('info', '检测到本窗口此前留下的本地草稿，仍保存在浏览器中；一旦开始编辑会以当前内容覆盖它');
      }
    }
  }

  private releaseMyLock(): void {
    mutateJSON<LockState>(KEYS.lock(this.currentDocId), (prev) =>
      prev && prev.holderTabId === this.tabId ? null : prev,
    );
  }

  // ---------- 交接 ----------

  requestHandoff(): void {
    if (this.crashed) return;
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (lock?.holderTabId === this.tabId) {
      this.log('info', '执笔权本来就在本窗口，无需申请交接');
      this.notify();
      return;
    }
    const key = KEYS.request(this.currentDocId);
    const req: RequestState = {
      id: uid('req'),
      docId: this.currentDocId,
      fromTabId: this.tabId,
      fromName: this.tabName,
      createdAt: Date.now(),
    };
    writeJSON(key, req);
    const who = lock ? `「${lock.holderName}」` : '当前空闲的执笔位';
    this.log('info', `已向 ${who} 发出交接申请；申请本身不会抢走执笔位置`);
    this.notify();
  }

  cancelRequest(): void {
    const key = KEYS.request(this.currentDocId);
    mutateJSON<RequestState>(key, (prev) => (prev && prev.fromTabId === this.tabId ? null : prev));
    this.log('info', '已撤回交接申请');
    this.notify();
  }

  /** 执笔方：确认保存后交接 */
  grantWithSave(): boolean {
    const saved = this.saveFormal('交接前确认保存');
    if (!saved) {
      this.log('warn', '保存未成功，交接已暂停；你仍持有执笔权，可以选择“保留草稿并交接”');
      this.notify();
      return false;
    }
    this.finishGrant('已确认保存并完成交接');
    return true;
  }

  /** 执笔方：保留本页草稿直接交接 */
  grantKeepDraft(): void {
    const buffer = this.buffers[this.currentDocId];
    if (buffer) {
      writeDraft(this.currentDocId, this.tabId, cloneLines(buffer));
      this.draftDirty[this.currentDocId] = true;
    }
    this.finishGrant('已保留本页草稿并完成交接（正式版本未改动）');
  }

  private finishGrant(text: string): void {
    this.releaseMyLock();
    this.log('success', text);
    const req = readJSON<RequestState>(KEYS.request(this.currentDocId));
    this.log('info', req ? `等待「${req.fromName}」自动接手…` : '没有待处理的申请，执笔位保持空闲');
    this.notify();
  }

  // ---------- 保存 ----------

  saveFormal(context = '正式保存'): boolean {
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (!lock || lock.holderTabId !== this.tabId) {
      this.log('error', '正式保存被拒绝：本窗口当前没有执笔权');
      this.notify();
      return false;
    }
    const doc = this.readDoc();
    const buffer = this.buffers[this.currentDocId];
    if (!doc || !buffer) {
      this.notify();
      return false;
    }
    if (doc.version !== lock.baseVersion) {
      writeDraft(doc.id, this.tabId, cloneLines(buffer));
      this.draftDirty[doc.id] = true;
      this.log(
        'error',
        `保存被拒绝：本页基于 v${lock.baseVersion}，而正式提纲已到 v${doc.version}（由「${doc.updatedBy}」保存）。你的文字已留作本窗口草稿，没有覆盖正式提纲。`,
      );
      this.notify();
      return false;
    }
    const next: OutlineDoc = {
      ...doc,
      version: doc.version + 1,
      updatedAt: Date.now(),
      updatedBy: this.tabName,
      lines: cloneLines(buffer),
    };
    writeJSON(KEYS.docs(doc.id), next);
    mutateJSON<LockState>(KEYS.lock(doc.id), (prev) =>
      prev && prev.holderTabId === this.tabId ? { ...prev, baseVersion: next.version } : prev,
    );
    this.bases[doc.id] = next.version;
    this.draftDirty[doc.id] = false;
    clearDraft(doc.id, this.tabId);
    this.log('success', `${context}成功：「${doc.name}」正式版本更新为 v${next.version}`);
    this.notify();
    return true;
  }

  /** 演练用：不经过锁、延迟返回的旧保存，用来演示版本冲突的拒绝结果 */
  simulateDelayedSave(): void {
    if (this.delayedSaving || this.crashed) return;
    const doc = this.readDoc();
    const buffer = this.buffers[this.currentDocId];
    if (!doc || !buffer) return;
    const base = this.bases[this.currentDocId];
    if (base === undefined) {
      this.log('warn', '本窗口还没有基于任何版本编辑过，无法模拟旧保存');
      this.notify();
      return;
    }
    this.delayedSaving = true;
    this.log('system', `模拟一个网络延迟的旧保存（基于 v${base}）正在路上…`);
    this.notify();
    window.setTimeout(() => {
      this.delayedSaving = false;
      const latest = this.readDoc();
      if (!latest) {
        this.notify();
        return;
      }
      if (latest.version !== base) {
        writeDraft(latest.id, this.tabId, cloneLines(buffer));
        this.draftDirty[latest.id] = true;
        this.log(
          'error',
          `延后的旧保存返回：它基于 v${base}，但正式提纲已是 v${latest.version}（由「${latest.updatedBy}」保存）。系统拒绝本次写入，你的内容只保留在本窗口草稿中。`,
        );
      } else {
        const next: OutlineDoc = {
          ...latest,
          version: latest.version + 1,
          updatedAt: Date.now(),
          updatedBy: this.tabName,
          lines: cloneLines(buffer),
        };
        writeJSON(KEYS.docs(latest.id), next);
        clearDraft(latest.id, this.tabId);
        this.log('success', `延后的保存恰好未过期，正式版本更新为 v${next.version}`);
      }
      this.notify();
    }, 1600);
  }

  // ---------- 崩溃 / 恢复 ----------

  simulateCrash(): void {
    if (this.crashed) return;
    this.crashed = true;
    this.writePresence();
    this.log('error', `模拟窗口突然关闭：心跳停止，若不恢复，执笔租约将在约 ${this.leaseMs / 1000} 秒后到期`);
    this.notify();
  }

  recover(): void {
    if (!this.crashed) return;
    this.crashed = false;
    this.writePresence();
    this.log('system', '窗口已恢复连接，正在重新读取共享状态…');
    const doc = this.readDoc();
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (doc && lock && lock.holderTabId !== this.tabId) {
      const myBase = this.bases[doc.id];
      const draft = readDraft(doc.id, this.tabId);
      this.log(
        'warn',
        `恢复后发现：「${lock.holderName}」已经接手「${doc.name}」，当前正式版本 v${doc.version}（你离开时基于 v${myBase ?? doc.version}）`,
      );
      if (draft) {
        this.recoveryNotice = {
          docId: doc.id,
          docName: doc.name,
          takenOverBy: lock.holderName,
          currentVersion: doc.version,
          myDraftVersion: myBase ?? doc.version,
        };
        this.log('info', '你崩溃前未确认的文字仍在本地草稿中，可另存为一份练习副本');
      }
    } else if (doc && lock?.holderTabId === this.tabId) {
      this.log('success', '租约尚未到期，执笔权仍属于本窗口，可以继续编辑');
    } else {
      this.log('info', '当前执笔位空闲，你可以申请或直接接手');
    }
    this.notify();
  }

  dismissRecovery(): void {
    this.recoveryNotice = null;
    this.notify();
  }

  saveAsPractice(): void {
    const doc = this.readDoc();
    if (!doc) return;
    const draft = readDraft(doc.id, this.tabId) ?? this.buffers[doc.id];
    if (!draft) {
      this.log('warn', '没有可另存的草稿内容');
      this.notify();
      return;
    }
    const copy: OutlineDoc = {
      id: uid('doc'),
      name: `${doc.name} · 练习副本（${this.tabName}）`,
      version: 1,
      updatedAt: Date.now(),
      updatedBy: this.tabName,
      lines: cloneLines(draft),
      isPractice: true,
      parentDocId: doc.id,
      sourceVersion: this.bases[doc.id] ?? doc.version,
    };
    writeJSON(KEYS.docs(copy.id), copy);
    this.buffers[copy.id] = cloneLines(copy.lines);
    this.bases[copy.id] = 1;
    this.draftDirty[copy.id] = false;
    if (this.recoveryNotice?.docId === doc.id) {
      this.recoveryNotice = { ...this.recoveryNotice, practiceDocId: copy.id };
    }
    this.currentDocId = copy.id;
    this.log('success', `已把本地草稿另存为「${copy.name}」，并切换到该副本；它与原提纲互不影响`);
    this.notify();
  }

  // ---------- 并发抢锁演练 ----------

  armContest(): void {
    if (this.crashed) return;
    const existing = readJSON<ContestState>(KEYS.contest);
    if (existing) {
      this.log('info', '已有一场同时接手演练在进行中');
      this.notify();
      return;
    }
    const contest: ContestState = {
      docId: this.currentDocId,
      startedAt: Date.now(),
      fireAt: Date.now() + CONTEST_DELAY,
    };
    writeJSON(KEYS.contest, contest);
    this.log('system', `已发起同时接手演练：${(CONTEST_DELAY / 1000).toFixed(1)} 秒后，打开本提纲的窗口将同时抢锁，只有一方能赢`);
    this.notify();
  }

  // ---------- 编辑器 ----------

  private requireHolder(): boolean {
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    return lock?.holderTabId === this.tabId && !this.crashed;
  }

  private persistBuffer(): void {
    const buffer = this.buffers[this.currentDocId];
    if (buffer) {
      writeDraft(this.currentDocId, this.tabId, cloneLines(buffer));
      this.draftDirty[this.currentDocId] = true;
    }
  }

  editLine(lineId: string, field: 'title' | 'note', value: string): void {
    if (!this.requireHolder()) return;
    const buffer = this.buffers[this.currentDocId];
    const line = buffer?.find((l) => l.id === lineId);
    if (!line) return;
    line[field] = value;
    this.persistBuffer();
    this.notify();
  }

  addLine(): void {
    if (!this.requireHolder()) return;
    const buffer = this.buffers[this.currentDocId];
    if (!buffer) return;
    buffer.push({ id: uid('ln'), title: '新的一行标题', note: '备注…' });
    this.persistBuffer();
    this.notify();
  }

  removeLine(lineId: string): void {
    if (!this.requireHolder()) return;
    const buffer = this.buffers[this.currentDocId];
    if (!buffer) return;
    this.buffers[this.currentDocId] = buffer.filter((l) => l.id !== lineId);
    this.persistBuffer();
    this.notify();
  }

  moveLine(lineId: string, dir: -1 | 1): void {
    if (!this.requireHolder()) return;
    const buffer = this.buffers[this.currentDocId];
    if (!buffer) return;
    const idx = buffer.findIndex((l) => l.id === lineId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= buffer.length) return;
    const [item] = buffer.splice(idx, 1);
    buffer.splice(target, 0, item);
    this.persistBuffer();
    this.notify();
  }

  // ---------- 视图与设置 ----------

  setCurrentDoc(docId: string): void {
    if (docId === this.currentDocId) return;
    this.currentDocId = docId;
    this.contestArmedAt = null;
    this.log('info', `切换到另一份提纲，当前页的锁与交接状态不受影响`);
    this.notify();
  }

  setLease(ms: number): void {
    this.leaseMs = Math.min(MAX_LEASE, Math.max(MIN_LEASE, ms));
    this.log('info', `租约时长设定为 ${this.leaseMs / 1000} 秒（崩溃后超过该时长，等待方可接手）`);
    this.notify();
  }

  rename(name: string): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    this.tabName = trimmed;
    this.writePresence();
    this.notify();
  }

  openInNewTab(): void {
    const url = `${location.pathname}?doc=${encodeURIComponent(this.currentDocId)}`;
    window.open(url, '_blank', 'noopener');
    this.log('info', '已在新标签页打开同一份提纲');
    this.notify();
  }

  resetAll(): void {
    this.clearTimer();
    window.removeEventListener('storage', this.onStorage);
    window.removeEventListener('beforeunload', this.onUnload);
    clearAll();
    clearLogs();
    location.reload();
  }

  clearLog(): void {
    clearLogs();
    this.logs = [];
    this.notify();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private handleUnload(): void {
    if (this.crashed) return;
    mutateJSON<Record<string, PresenceEntry>>(KEYS.presence, (prev) => {
      const map = prev ?? {};
      delete map[this.tabId];
      return map;
    });
    const lock = readJSON<LockState>(KEYS.lock(this.currentDocId));
    if (lock?.holderTabId === this.tabId) {
      writeJSON(KEYS.lock(this.currentDocId), null);
    }
    mutateJSON<RequestState>(KEYS.request(this.currentDocId), (prev) =>
      prev && prev.fromTabId === this.tabId ? null : prev,
    );
  }

  // ---------- 快照 ----------

  private rebuild(): void {
    const now = Date.now();
    const docs = this.readAllDocs();
    const doc = docs.find((d) => d.id === this.currentDocId) ?? docs[0] ?? null;
    if (doc && doc.id !== this.currentDocId) this.currentDocId = doc.id;

    const lock = doc ? readJSON<LockState>(KEYS.lock(doc.id)) : null;
    const presenceMap = readJSON<Record<string, PresenceEntry>>(KEYS.presence) ?? {};
    const peers = Object.values(presenceMap)
      .filter((e) => e.tabId !== this.tabId)
      .filter((e) => now - e.seenAt <= (e.crashed ? CRASHED_TTL : PRESENCE_TTL))
      .sort((a, b) => a.letter.localeCompare(b.letter));

    const role: Role = !lock ? 'idle' : lock.holderTabId === this.tabId ? 'holder' : 'waiter';
    const request = doc ? readJSON<RequestState>(KEYS.request(doc.id)) : null;
    const contest = readJSON<ContestState>(KEYS.contest);

    if (doc) {
      if (role === 'holder' && this.buffers[doc.id] !== undefined) {
        // 执笔窗口：保留本页缓冲区（未保存改动只在本窗口可见）
      } else {
        // 非执笔窗口：优先展示本窗口留存的草稿，否则对齐最新正式保存版本
        const storedDraft = readDraft(doc.id, this.tabId);
        this.buffers[doc.id] = storedDraft ? cloneLines(storedDraft) : cloneLines(doc.lines);
      }
    }
    const buffer = doc ? this.buffers[doc.id] ?? [] : [];
    const leaseRemainingMs = lock ? Math.max(0, lock.leaseMs - (now - lock.heartbeatAt)) : null;

    this.snap = {
      tabId: this.tabId,
      tabName: this.tabName,
      letter: this.letter,
      crashed: this.crashed,
      leaseMs: this.leaseMs,
      currentDocId: this.currentDocId,
      docs,
      role,
      holderName: lock?.holderName ?? null,
      baseVersion: lock && lock.holderTabId === this.tabId ? lock.baseVersion : (this.bases[this.currentDocId] ?? null),
      leaseRemainingMs,
      peers,
      requests: request ? [request] : [],
      contest: contest && doc && contest.docId === doc.id ? contest : null,
      contestArmed: this.contestArmedAt !== null && contest?.docId === this.currentDocId,
      contestFireAt: contest?.docId === this.currentDocId ? contest.fireAt : null,
      buffer,
      draftSaved: !!this.draftDirty[this.currentDocId],
      delayedSaving: this.delayedSaving,
      recoveryNotice: this.recoveryNotice,
      logs: this.logs,
    };
    this.listeners.forEach((cb) => cb());
  }
}

export const engine: CollabEngine =
  (import.meta.hot?.data.engine as CollabEngine | undefined) ?? new CollabEngine();

if (import.meta.hot) {
  import.meta.hot.data.engine = engine;
}
