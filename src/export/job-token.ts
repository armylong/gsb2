// 任务代际防护：每个导出任务一个单调递增的代际 id。
// 只有“最新一代”的结果允许提交下载；旧任务晚到的结果一律丢弃。
export class JobGeneration {
  private latestId = 0;

  /** 开启新一代任务，返回其 id。 */
  next(): number {
    return ++this.latestId;
  }

  current(): number {
    return this.latestId;
  }

  isLatest(id: number): boolean {
    return id === this.latestId;
  }

  /** 取消/被取代时作废旧一代（不开启新任务）。 */
  invalidate(): number {
    return ++this.latestId;
  }
}

export class ExportCanceledError extends Error {
  constructor() {
    super('导出已取消');
    this.name = 'ExportCanceled';
  }
}

export function isExportCanceled(error: unknown): boolean {
  return error instanceof ExportCanceledError || (error as { name?: string } | null)?.name === 'ExportCanceled';
}
