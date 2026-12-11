// 摘要筛选管线。
// 关键正确性：每次 run() 取得单调递增的 generation；分块扫描期间在每个块边界
// 检查代次，一旦有更新的筛选发起，旧运行立即抛出 StaleRunError。
// 视图层只提交“当前代次”的结果，因此快速替换筛选条件时，迟到的结果不可能改写视图。
// 这不是模拟延迟：12000 条记录按块让出事件循环，使多次快速替换产生真实的交错。

import type { CalibrationRecord, FilterCriteria } from './types';
import { queryTokens, searchHaystack } from './identity';

export class StaleRunError extends Error {
  constructor(public readonly runGen: number, public readonly currentGen: number) {
    super(`stale filter run ${runGen} superseded by ${currentGen}`);
    this.name = 'StaleRunError';
  }
}

export interface FilterResult {
  gen: number;
  criteria: FilterCriteria;
  items: CalibrationRecord[];
  matched: number;
  scanMs: number;
  aborted: boolean;
}

const CHUNK_SIZE = 1500;

function yieldToEventLoop(): Promise<void> {
  // 优先用 scheduler.yield（若可用），否则 MessageChannel 宏任务，避免 setTimeout 节流
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) return scheduler.yield();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(0);
  });
}

export class FilterPipeline {
  private gen = 0;
  private readonly haystacks: string[];
  /** 被代次取代而中止的旧运行次数（性能/竞态探针读取） */
  staleAborts = 0;
  /** 最近一次成功提交的代次 */
  lastCommittedGen = 0;

  constructor(private readonly records: readonly CalibrationRecord[]) {
    this.haystacks = records.map(searchHaystack);
  }

  get currentGen(): number {
    return this.gen;
  }

  /**
   * 执行一次筛选。调用方应当：
   *   pipeline.run(c).then(r => commit(r), e => { if (!(e instanceof StaleRunError)) throw e })
   * 只有最新一次 run 能正常返回结果；旧 run 会在块边界抛 StaleRunError。
   */
  async run(criteria: FilterCriteria): Promise<FilterResult> {
    const gen = ++this.gen;
    const tokens = queryTokens(criteria.query);
    const t0 = (globalThis.performance?.now?.() ?? Date.now());
    const items: CalibrationRecord[] = [];

    for (let start = 0; start < this.records.length; start += CHUNK_SIZE) {
      // 块边界代次检查：快速连续替换筛选时，旧运行在这里退出
      if (gen !== this.gen) {
        this.staleAborts++;
        throw new StaleRunError(gen, this.gen);
      }
      const end = Math.min(start + CHUNK_SIZE, this.records.length);
      for (let i = start; i < end; i++) {
        const r = this.records[i];
        if (criteria.status !== 'all' && r.status !== criteria.status) continue;
        if (criteria.batch !== 'all' && r.batchId !== criteria.batch) continue;
        if (tokens.length > 0) {
          const hay = this.haystacks[i];
          let ok = true;
          for (const tok of tokens) {
            if (!hay.includes(tok)) {
              ok = false;
              break;
            }
          }
          if (!ok) continue;
        }
        items.push(r);
      }
      // 让出主线程，保证输入期间 UI 与（可能同时打开的）图形交互不被长任务阻塞
      await yieldToEventLoop();
    }

    if (gen !== this.gen) {
      this.staleAborts++;
      throw new StaleRunError(gen, this.gen);
    }
    const scanMs = (globalThis.performance?.now?.() ?? Date.now()) - t0;
    this.lastCommittedGen = gen;
    return { gen, criteria, items, matched: items.length, scanMs, aborted: false };
  }
}

/**
 * 视图层提交守卫：即使未来有人绕过 pipeline 直接持有异步结果，
 * 也必须通过 ViewToken 才能写入视图。
 */
export class ViewCommitGuard {
  private token = 0;
  next(): number {
    return ++this.token;
  }
  isCurrent(t: number): boolean {
    return t === this.token;
  }
  get current(): number {
    return this.token;
  }
}
