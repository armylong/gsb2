/**
 * 引用目录流式引擎。
 *
 * 架构约定（对应需求 2、5）：
 * - 引用一旦绑定 targetKey 即不可变；引擎下发 ref-emitted 后不保留引用正文，
 *   调用方 sink 自己持久化（属于「调用方保存的结果」，不计入引擎工作内存）。
 * - REDIRECT 永远是追加边，不改写任何已确认引用的 targetKey；
 *   最终链路可随时用 walkChain()/snapshot() 基于重定向图重算，与分块方式无关。
 */

import { LineTokenizer, ParseError } from './tokenizer.ts';
import { Utf8LineSplitter } from './utf8.ts';
import type { IncompleteTail, RawLine } from './utf8.ts';
import type {
  BytePos,
  ChainWalk,
  EngineEvent,
  MemoryStats,
  RedirectEdge,
  RefStatus,
  RefView,
  Snapshot,
  Target,
  TargetKey,
} from './types.ts';

export interface EngineOptions {
  /** 单条记录最大字节数，超出报 parse-error 并丢弃该行；默认 4 MiB */
  maxLineBytes?: number;
  /** 结果之外工作内存的软上限（字节），超出下一次登记/喂入抛错；默认 32 MiB */
  workingMemoryLimit?: number;
}

interface Pending {
  ref: RefView;
  buckets: string[];
  rawName: string;
  docId: string | null;
  qualifiedKey: TargetKey | null;
}

type TokenLike = { text: string; byteOffset: number; byteLength: number };

class RecordError extends Error {}

const KIND_ENTRY = 'entry';
const KIND_CHAPTER = 'chapter';
const DEFAULT_WORKING_LIMIT = 32 * 1024 * 1024;
const DEFAULT_MAX_LINE = 4 * 1024 * 1024;

export class ReferenceIndex {
  private readonly targets = new Map<TargetKey, Target>();
  private readonly localAliases = new Map<string, Map<string, TargetKey>>();
  private readonly publicAliases = new Map<string, TargetKey>();
  private readonly redirects = new Map<TargetKey, RedirectEdge>();
  /** bucket 名 -> 挂在该桶上的未决引用 */
  private readonly pending = new Map<string, Pending[]>();
  /** 尚未到达的目标键 -> 指向它的别名桶名（目标到达时唤醒） */
  private readonly aliasBucketsByTarget = new Map<TargetKey, string[]>();
  private readonly pendingPages = new Map<TargetKey, { page: number; at: BytePos }>();
  /** end() 之后仍未决（已终态化）的引用，属于最终结果的一部分 */
  private readonly unresolved: RefView[] = [];

  private splitter: Utf8LineSplitter | null = null;
  private currentStream: string | null = null;
  /** 当前流是否已 endStream（之后再 push 需重新挂接以拼接残段） */
  private streamEnded = false;
  private currentDoc: string | null = null;
  /** 已消费的全局字节数（用于新流的 startingGlobalOffset） */
  private globalBytes = 0;
  /** 上一个流遗留、尚未拼入新流的残段 */
  private carriedTail: IncompleteTail | null = null;
  private refSeq = 0;
  private closed = false;

  private readonly tokenizer = new LineTokenizer();
  private readonly maxLineBytes: number;
  private readonly workingMemoryLimit: number;
  private readonly sink: (e: EngineEvent) => void;

  constructor(sink: (e: EngineEvent) => void, opts: EngineOptions = {}) {
    this.sink = sink;
    this.maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE;
    this.workingMemoryLimit = opts.workingMemoryLimit ?? DEFAULT_WORKING_LIMIT;
  }

  // ---------------------------------------------------------------- 输入入口

  /** 喂入一个字节块。streamId 标识来源（同一份索引可拆成多段传入）。 */
  push(chunk: Uint8Array, streamId = 'default'): void {
    if (this.closed) throw new Error('引擎已 end()，不能再接收输入');
    if (chunk.length === 0) return;
    // 流 id 变化，或上一个流已 endStream（其残段待拼接）时，重新挂接拆分器
    if (this.splitter === null || this.currentStream !== streamId || this.streamEnded) {
      this.attachStream(streamId);
    }
    const splitter = this.splitter!;
    splitter.pushBytes(chunk);
    this.globalBytes += chunk.length;
    for (const line of splitter.drainLines()) this.processLine(line);
  }

  /**
   * 结束当前流：若尾部留有半条记录，发出 incomplete 事件并**保留残段**，
   * 之后 push 的字节会自动与残段拼接（位置连续、不重复计数）。
   * 残段属于损坏/独立输入时，调用 discardTail() 显式丢弃。
   */
  endStream(streamId = 'default'): IncompleteTail | null {
    if (this.splitter === null || this.currentStream !== streamId) return null;
    const tail = this.splitter.flush();
    this.streamEnded = true;
    if (tail) {
      this.carriedTail = tail;
      this.sink({
        type: 'incomplete',
        bytes: tail.bytes,
        text: tail.text,
        pos: this.posFromTail(tail),
      });
    }
    return tail;
  }

  /** 丢弃未完成残段；其后独立讲义的记录照常处理。 */
  discardTail(): void {
    this.carriedTail = null;
    this.splitter?.flush();
  }

  /** 全部输入结束：终态化未决引用并返回快照。 */
  end(): Snapshot {
    const tail = this.splitter?.flush() ?? null;
    if (tail) {
      this.sink({
        type: 'incomplete',
        bytes: tail.bytes,
        text: tail.text,
        pos: this.posFromTail(tail),
      });
    }
    // 终态化所有未决引用：目标从未到达 => missing（与 cycle 严格区分）
    for (const bucket of [...this.pending.keys()]) {
      for (const p of [...(this.pending.get(bucket) ?? [])]) {
        if (p.ref.targetKey !== null) continue;
        p.ref.status = 'missing';
        p.ref.reason = p.qualifiedKey
          ? `target-never-received: ${p.qualifiedKey}`
          : `target-never-received: ${p.rawName}`;
        this.unresolved.push(p.ref);
        this.sink({ type: 'ref-updated', ref: p.ref });
      }
    }
    this.pending.clear();
    this.aliasBucketsByTarget.clear();

    for (const [key, pp] of this.pendingPages) {
      this.sink({ type: 'parse-error', message: `PAGE 的目标不存在：${key}`, at: pp.at });
    }
    this.pendingPages.clear();
    this.closed = true;
    return this.snapshot();
  }

  // ---------------------------------------------------------------- 记录处理

  private processLine(line: RawLine): void {
    if (line.bytes.length > this.maxLineBytes) {
      this.sink({
        type: 'parse-error',
        message: `单条记录超过 ${this.maxLineBytes} 字节，已丢弃`,
        at: this.linePos(line, 0, line.bytes.length),
      });
      return;
    }
    let tokens: TokenLike[];
    try {
      tokens = this.tokenizer.tokenize(line.bytes);
    } catch (err) {
      const pe = err as ParseError;
      this.sink({
        type: 'parse-error',
        message: pe.message,
        at: this.linePos(line, pe.tokenOffset, pe.tokenLength),
      });
      return;
    }
    if (tokens.length === 0) return;

    const first = tokens[0]!;
    const last = tokens[tokens.length - 1]!;
    const pos = this.linePos(line, first.byteOffset, last.byteOffset + last.byteLength - first.byteOffset);
    const kw = first.text;
    const args = tokens.slice(1);
    try {
      switch (kw) {
        case 'DOC':
          this.onDoc(args, pos);
          break;
        case 'END':
          this.onEnd(args, pos);
          break;
        case 'CHAPTER':
          this.onTarget(KIND_CHAPTER, args, pos);
          break;
        case 'ENTRY':
          this.onTarget(KIND_ENTRY, args, pos);
          break;
        case 'ALIAS':
          this.onAlias(false, args, pos);
          break;
        case 'PUBLIC':
          if (args[0]?.text !== 'ALIAS') throw new RecordError('PUBLIC 后必须跟 ALIAS');
          this.onAlias(true, args.slice(1), pos);
          break;
        case 'REF':
          this.onRef(args, pos);
          break;
        case 'REDIRECT':
          this.onRedirect(args, pos);
          break;
        case 'PAGE':
          this.onPage(args, pos);
          break;
        default:
          throw new RecordError(`未知记录类型：${kw}`);
      }
    } catch (err) {
      // 记录级错误降级为 parse-error；致命错误（如工作内存超限）必须穿透
      if (!(err instanceof RecordError)) throw err;
      this.sink({ type: 'parse-error', message: err.message, at: pos });
    }
  }

  private onDoc(args: TokenLike[], pos: BytePos): void {
    const { positional } = splitScopes(args);
    const docId = positional[0]?.text;
    if (!docId) throw new RecordError('DOC 缺少讲义 id');
    if (this.currentDoc !== null) {
      this.sink({
        type: 'parse-error',
        message: `讲义 ${this.currentDoc} 未显式 END 即开启新讲义，已隐式关闭`,
        at: pos,
      });
    }
    this.currentDoc = docId;
    if (!this.localAliases.has(docId)) this.localAliases.set(docId, new Map());
    this.sink({ type: 'doc-opened', docId, at: pos });
  }

  private onEnd(args: TokenLike[], _pos: BytePos): void {
    const docId = args[0]?.text;
    if (docId && this.currentDoc && docId !== this.currentDoc) {
      throw new RecordError(`END ${docId} 与当前讲义 ${this.currentDoc} 不匹配`);
    }
    if (this.currentDoc === null) throw new RecordError('END 没有对应的 DOC');
    this.currentDoc = null;
  }

  private onTarget(kind: 'chapter' | 'entry', args: TokenLike[], pos: BytePos): void {
    if (!this.currentDoc) throw new RecordError(`${kind.toUpperCase()} 必须位于 DOC ... END 之内`);
    const { positional, scopes } = splitScopes(args);
    const name = positional[0]?.text;
    if (!name) throw new RecordError(`${kind.toUpperCase()} 缺少名称`);
    const key = this.targetKey(this.currentDoc, kind, name);
    if (this.targets.has(key)) {
      this.sink({ type: 'parse-error', message: `目标重复定义：${key}，首次定义保持有效`, at: pos });
      return;
    }
    const target: Target = {
      key,
      docId: this.currentDoc,
      kind,
      name,
      scopes,
      page: null,
      definedAt: pos,
    };
    this.targets.set(key, target);
    this.sink({ type: 'target-defined', target });

    // 唤醒：限定名引用、本地同名引用、指向该键的别名桶
    this.wakeBucket(this.bucketKey(key));
    this.wakeBucket(this.bucketLocalName(this.currentDoc, name));
    for (const b of this.aliasBucketsByTarget.get(key) ?? []) this.wakeBucket(b);
    this.aliasBucketsByTarget.delete(key);

    const pp = this.pendingPages.get(key);
    if (pp) {
      target.page = pp.page;
      this.pendingPages.delete(key);
      this.sink({ type: 'page-updated', key, page: pp.page, at: pp.at });
    }
  }

  private onAlias(isPublic: boolean, args: TokenLike[], pos: BytePos): void {
    const arrow = args.findIndex((t) => t.text === '->');
    if (arrow <= 0 || arrow !== args.length - 2) {
      throw new RecordError('别名语法：ALIAS 别名 -> 目标');
    }
    const alias = args[0]!.text;
    const targetToken = args[args.length - 1]!.text;
    let key: TargetKey;
    if (isQualified(targetToken)) {
      key = parseQualified(targetToken);
    } else {
      if (!this.currentDoc) throw new RecordError('本地别名必须位于 DOC 内，或使用 doc#kind:name 限定名');
      const resolved = this.resolveLocalName(targetToken, this.currentDoc);
      if (resolved.kind === 'ambiguous') throw new RecordError(`本地名称歧义：${targetToken}`);
      if (resolved.kind === 'none') throw new RecordError(`别名目标暂不可解析：${targetToken}`);
      key = resolved.key;
    }

    if (isPublic) {
      if (this.publicAliases.has(alias)) {
        this.sink({ type: 'parse-error', message: `公共别名重复：${alias}，首次定义保持有效`, at: pos });
        return;
      }
      this.publicAliases.set(alias, key);
      this.sink({ type: 'alias-added', alias, targetKey: key, isPublic: true, docId: null, at: pos });
    } else {
      const docId = this.currentDoc!;
      const map = this.localAliases.get(docId)!;
      if (map.has(alias)) {
        this.sink({ type: 'parse-error', message: `讲义 ${docId} 本地别名重复：${alias}，首次定义保持有效`, at: pos });
        return;
      }
      map.set(alias, key);
      this.sink({ type: 'alias-added', alias, targetKey: key, isPublic: false, docId, at: pos });
    }

    const bucket = isPublic
      ? this.bucketPublicAlias(alias)
      : this.bucketLocalAlias(this.currentDoc!, alias);
    if (!this.targets.has(key)) {
      const list = this.aliasBucketsByTarget.get(key) ?? [];
      list.push(bucket);
      this.aliasBucketsByTarget.set(key, list);
    }
    this.wakeBucket(bucket);
  }

  private onRef(args: TokenLike[], pos: BytePos): void {
    const arrow = args.findIndex((t) => t.text === '->');
    let label: string;
    let targetToken: string;
    if (arrow >= 0) {
      if (arrow === 0 || arrow !== args.length - 2) throw new RecordError('引用语法：REF [标签] -> 目标');
      label = args.slice(0, arrow).map((t) => t.text).join(' ');
      targetToken = args[args.length - 1]!.text;
    } else {
      if (args.length === 0) throw new RecordError('REF 缺少目标');
      targetToken = args[0]!.text;
      label = targetToken;
    }

    const ref: RefView = {
      id: ++this.refSeq,
      rawName: label,
      targetKey: null,
      status: 'pending',
      docId: this.currentDoc,
      pos,
      chain: [],
    };
    this.sink({ type: 'ref-emitted', ref });

    const qualified = isQualified(targetToken) ? parseQualified(targetToken) : null;
    const p: Pending = {
      ref,
      buckets: [],
      rawName: targetToken,
      docId: this.currentDoc,
      qualifiedKey: qualified,
    };

    if (qualified) {
      if (this.targets.has(qualified)) this.bind(p, qualified);
      else this.register(p, this.bucketKey(qualified));
      return;
    }

    const resolved = this.currentDoc
      ? this.resolveLocalName(targetToken, this.currentDoc)
      : ({ kind: 'none' } as const);
    if (resolved.kind === 'ok') {
      this.bind(p, resolved.key);
      return;
    }
    if (resolved.kind === 'ambiguous') {
      ref.status = 'missing';
      ref.reason = `ambiguous-local-name: ${targetToken}`;
      this.unresolved.push(ref);
      this.sink({ type: 'ref-updated', ref });
      return;
    }
    const pubKey = this.publicAliases.get(targetToken);
    if (pubKey !== undefined && this.targets.has(pubKey)) {
      this.bind(p, pubKey);
      return;
    }
    // 全部候选桶登记；唤醒时按优先级重新解析，先到先绑定、绑定后冻结
    if (this.currentDoc) {
      this.register(p, this.bucketLocalName(this.currentDoc, targetToken));
      this.register(p, this.bucketLocalAlias(this.currentDoc, targetToken));
    }
    this.register(p, this.bucketPublicAlias(targetToken));
    if (pubKey !== undefined) {
      const list = this.aliasBucketsByTarget.get(pubKey) ?? [];
      list.push(this.bucketPublicAlias(targetToken));
      this.aliasBucketsByTarget.set(pubKey, list);
    }
  }

  private onRedirect(args: TokenLike[], pos: BytePos): void {
    const arrow = args.findIndex((t) => t.text === '->');
    if (arrow !== 1 || args.length !== 3) throw new RecordError('重定向语法：REDIRECT 源 -> 目标');
    const fromKey = this.resolveNameOrQualified(args[0]!.text);
    const toToken = args[2]!.text;
    const toKey = isQualified(toToken)
      ? parseQualified(toToken)
      : this.requireLocalPlain(toToken);

    if (!this.targets.has(fromKey)) {
      throw new RecordError(`重定向源必须是已存在的目标：${fromKey}`);
    }
    if (this.redirects.has(fromKey)) {
      this.sink({ type: 'parse-error', message: `目标 ${fromKey} 已有重定向，首次定义保持有效`, at: pos });
      return;
    }
    const edge: RedirectEdge = {
      from: fromKey,
      to: toKey,
      toExists: this.targets.has(toKey),
      at: pos,
    };
    this.redirects.set(fromKey, edge);
    // 原去向由 targets/引用绑定保留；重定向只是追加边
    this.sink({ type: 'redirect-added', edge, originalTargetPreserved: true });
  }

  private onPage(args: TokenLike[], pos: BytePos): void {
    const filtered = args.filter((t) => t.text !== '=');
    if (filtered.length !== 2) throw new RecordError('页号语法：PAGE 目标 = 页号');
    const nameToken = filtered[0]!.text;
    const page = Number(filtered[1]!.text);
    if (!Number.isInteger(page) || page < 0) throw new RecordError('页号必须是非负整数');
    const key = isQualified(nameToken)
      ? parseQualified(nameToken)
      : this.requireLocalPlain(nameToken);
    const target = this.targets.get(key);
    if (target) {
      target.page = page;
      this.sink({ type: 'page-updated', key, page, at: pos });
    } else {
      // 页号早于章节到达：暂存，目标定义时补发
      this.pendingPages.set(key, { page, at: pos });
    }
  }

  // ---------------------------------------------------------------- 绑定与唤醒

  private bind(p: Pending, key: TargetKey): void {
    if (p.ref.targetKey !== null) return; // 冻结：永不改写
    p.ref.targetKey = key;
    const walk = this.walkChain(key);
    p.ref.chain = walk.hops;
    if (walk.kind === 'cycle') {
      p.ref.status = 'cycle';
      p.ref.cycle = walk.cycle;
    } else if (walk.kind === 'broken') {
      p.ref.status = 'missing';
      p.ref.reason = `redirect-target-missing: ${walk.missingHop}`;
    } else {
      p.ref.status = 'resolved';
    }
    this.removePending(p);
    this.sink({ type: 'ref-updated', ref: p.ref });
  }

  private wakeBucket(bucket: string): void {
    const list = this.pending.get(bucket);
    if (!list || list.length === 0) return;
    // 复制遍历，bind 会从各桶摘除元素
    for (const p of [...list]) {
      if (p.ref.targetKey !== null) continue;
      if (p.qualifiedKey) {
        if (this.targets.has(p.qualifiedKey)) this.bind(p, p.qualifiedKey);
        continue;
      }
      const re = p.docId ? this.resolveLocalName(p.rawName, p.docId) : ({ kind: 'none' } as const);
      if (re.kind === 'ok') {
        this.bind(p, re.key);
        continue;
      }
      const pubKey = this.publicAliases.get(p.rawName);
      if (pubKey !== undefined && this.targets.has(pubKey)) {
        this.bind(p, pubKey);
      }
    }
  }

  private register(p: Pending, bucket: string): void {
    if (p.buckets.includes(bucket)) return;
    p.buckets.push(bucket);
    const list = this.pending.get(bucket) ?? [];
    list.push(p);
    this.pending.set(bucket, list);
    this.enforceWorkingLimit();
  }

  private removePending(p: Pending): void {
    for (const b of p.buckets) {
      const list = this.pending.get(b);
      if (!list) continue;
      const idx = list.indexOf(p);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.pending.delete(b);
    }
    p.buckets = [];
  }

  // ---------------------------------------------------------------- 名称解析

  /**
   * 本地名称优先级（确定性）：
   * 1. 本讲义同名目标（entry 与 chapter 同时命中 => ambiguous）
   * 2. 本讲义本地别名
   * 3. 不命中（公共别名由调用方处理）
   */
  private resolveLocalName(
    name: string,
    docId: string,
  ): { kind: 'ok'; key: TargetKey } | { kind: 'none' } | { kind: 'ambiguous' } {
    const entryKey = this.targetKey(docId, KIND_ENTRY, name);
    const chapterKey = this.targetKey(docId, KIND_CHAPTER, name);
    const hasEntry = this.targets.has(entryKey);
    const hasChapter = this.targets.has(chapterKey);
    if (hasEntry && hasChapter) return { kind: 'ambiguous' };
    if (hasEntry) return { kind: 'ok', key: entryKey };
    if (hasChapter) return { kind: 'ok', key: chapterKey };
    const aliasKey = this.localAliases.get(docId)?.get(name);
    if (aliasKey !== undefined) return { kind: 'ok', key: aliasKey };
    return { kind: 'none' };
  }

  private resolveNameOrQualified(token: string): TargetKey {
    if (isQualified(token)) return parseQualified(token);
    if (!this.currentDoc) throw new RecordError(`裸名 ${token} 只能在 DOC 内使用`);
    return this.requireLocalPlain(token);
  }

  private requireLocalPlain(token: string): TargetKey {
    const r = this.resolveLocalName(token, this.currentDoc!);
    if (r.kind === 'ambiguous') throw new RecordError(`本地名称歧义：${token}`);
    if (r.kind === 'none') throw new RecordError(`无法解析本地名称：${token}`);
    return r.key;
  }

  /** 沿重定向边游走：terminal / cycle / broken 三态严格区分 */
  walkChain(startKey: TargetKey): ChainWalk {
    const hops: TargetKey[] = [startKey];
    const visited = new Set<TargetKey>([startKey]);
    let cur = startKey;
    for (;;) {
      const edge = this.redirects.get(cur);
      if (!edge) return { kind: 'terminal', terminal: cur, hops };
      const next = edge.to;
      if (visited.has(next)) {
        const at = hops.indexOf(next);
        return { kind: 'cycle', cycle: [...hops.slice(at), next], hops: [...hops, next] };
      }
      if (!this.targets.has(next)) {
        return { kind: 'broken', missingHop: next, hops: [...hops, next] };
      }
      visited.add(next);
      hops.push(next);
      cur = next;
    }
  }

  /** 目标是否在给定生效范围内（无 scope 限制的目标对任意范围可见） */
  targetInScope(key: TargetKey, scope: string): boolean {
    const t = this.targets.get(key);
    if (!t) return false;
    return t.scopes.length === 0 || t.scopes.includes(scope);
  }

  // ---------------------------------------------------------------- 快照与内存

  snapshot(): Snapshot {
    return {
      targets: new Map(this.targets),
      localAliases: new Map([...this.localAliases].map(([d, m]) => [d, new Map(m)])),
      publicAliases: new Map(this.publicAliases),
      redirects: new Map(this.redirects),
      unresolved: [...this.unresolved],
      refCount: this.refSeq,
      targetCount: this.targets.size,
    };
  }

  memoryStats(): MemoryStats {
    let resultGraphBytes = 0;
    let aliasCount = 0;
    for (const t of this.targets.values()) {
      resultGraphBytes += estimateStr(t.key) + estimateStr(t.docId) + estimateStr(t.name) + 160;
      for (const s of t.scopes) resultGraphBytes += estimateStr(s);
    }
    for (const [doc, m] of this.localAliases) {
      resultGraphBytes += estimateStr(doc) + 64;
      for (const [alias, key] of m) {
        resultGraphBytes += estimateStr(alias) + estimateStr(key) + 64;
        aliasCount++;
      }
    }
    for (const [alias, key] of this.publicAliases) {
      resultGraphBytes += estimateStr(alias) + estimateStr(key) + 64;
      aliasCount++;
    }
    for (const edge of this.redirects.values()) {
      resultGraphBytes += estimateStr(edge.from) + estimateStr(edge.to) + 96;
    }
    // 终态未决条目是最终结果的一部分
    for (const r of this.unresolved) resultGraphBytes += estimateRef(r);

    let workingBytes = this.splitter?.bufferedBytes ?? 0;
    // 一条未决引用可能挂在多个候选桶上；按引用身份去重统计，
    // 工作内存则按实际登记（桶×引用）逐条累加。
    const uniquePending = new Set<Pending>();
    for (const list of this.pending.values()) {
      for (const p of list) {
        workingBytes += estimateRef(p.ref);
        uniquePending.add(p);
      }
    }
    for (const [key, list] of this.aliasBucketsByTarget) {
      workingBytes += estimateStr(key) + list.length * 48;
    }
    for (const [key, pp] of this.pendingPages) workingBytes += estimateStr(key) + 48;

    return {
      resultGraphBytes,
      workingBytes,
      pendingCount: uniquePending.size,
      targetCount: this.targets.size,
      aliasCount,
      redirectCount: this.redirects.size,
    };
  }

  // ---------------------------------------------------------------- 内部工具

  private attachStream(streamId: string): void {
    // endStream 已把残段 flush 到 carriedTail；否则现场 flush 旧拆分器。
    // 注意必须优先使用 carriedTail——旧拆分器此时已被清空，再 flush 只会得到 null。
    const tail = this.carriedTail ?? this.splitter?.flush() ?? null;
    // 新流 current 区的首字节全局偏移 = 已接收字节（残段已计入），
    // prependTail 内部会把 current.globalStart 再顺延到残段末端，故无重复计数。
    this.splitter = new Utf8LineSplitter(streamId, this.globalBytes);
    if (tail && tail.bytes.length > 0) {
      this.splitter.prependTail(tail);
    }
    this.carriedTail = null;
    this.currentStream = streamId;
    this.streamEnded = false;
  }

  private targetKey(docId: string, kind: string, name: string): TargetKey {
    return `${docId}#${kind}:${name}`;
  }

  private bucketKey(key: TargetKey): string {
    return `key:${key}`;
  }
  private bucketLocalName(docId: string, name: string): string {
    return `lname:${docId} ${name}`;
  }
  private bucketLocalAlias(docId: string, name: string): string {
    return `lalias:${docId} ${name}`;
  }
  private bucketPublicAlias(name: string): string {
    return `palias:${name}`;
  }

  private posFromTail(tail: IncompleteTail): BytePos {
    return {
      stream: tail.stream,
      line: tail.lineNo,
      byteOffset: tail.globalOffset,
      streamByteOffset: tail.streamOffset,
      byteLength: tail.bytes.length,
    };
  }

  private linePos(line: RawLine, tokenOffset: number, byteLength: number): BytePos {
    return {
      stream: line.stream,
      line: line.lineNo,
      byteOffset: line.globalOffset + tokenOffset,
      streamByteOffset: line.streamOffset + tokenOffset,
      byteLength,
    };
  }

  private enforceWorkingLimit(): void {
    if (this.memoryStats().workingBytes > this.workingMemoryLimit) {
      throw new Error(`工作内存超过软上限 ${this.workingMemoryLimit} 字节`);
    }
  }
}

// ---------------------------------------------------------------- 辅助

function splitScopes(args: TokenLike[]): { positional: TokenLike[]; scopes: string[] } {
  const idx = args.findIndex((t) => t.text === 'SCOPE');
  if (idx < 0) return { positional: args, scopes: [] };
  return { positional: args.slice(0, idx), scopes: args.slice(idx + 1).map((t) => t.text) };
}

export function isQualified(token: string): boolean {
  const hash = token.indexOf('#');
  if (hash <= 0) return false;
  const rest = token.slice(hash + 1);
  const colon = rest.indexOf(':');
  if (colon <= 0) return false;
  const kind = rest.slice(0, colon);
  return kind === KIND_ENTRY || kind === KIND_CHAPTER;
}

export function parseQualified(token: string): TargetKey {
  if (!isQualified(token)) throw new RecordError(`非法限定名：${token}`);
  return token;
}

function estimateStr(s: string): number {
  return s.length * 2 + 24;
}

function estimateRef(r: RefView): number {
  let n = 120 + estimateStr(r.rawName);
  if (r.targetKey) n += estimateStr(r.targetKey);
  for (const h of r.chain) n += estimateStr(h);
  if (r.cycle) for (const c of r.cycle) n += estimateStr(c);
  if (r.reason) n += estimateStr(r.reason);
  return n;
}

export type { RefStatus };
