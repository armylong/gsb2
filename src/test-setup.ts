/**
 * vitest 的 jsdom 环境没有 DataTransfer / ClipboardEvent.clipboardData,
 * 这里补一个最小实现, 供粘贴相关组件测试使用。
 */
class DataTransferPolyfill implements DataTransfer {
  private store = new Map<string, string>()
  dropEffect: DataTransfer['dropEffect'] = 'none'
  effectAllowed: DataTransfer['effectAllowed'] = 'uninitialized'
  readonly files: FileList = undefined as unknown as FileList
  readonly items: DataTransferItemList = undefined as unknown as DataTransferItemList
  readonly types: readonly string[] = []

  setData(format: string, data: string): void {
    this.store.set(format, data)
  }
  getData(format: string): string {
    return this.store.get(format) ?? ''
  }
  clearData(format?: string): void {
    if (format) this.store.delete(format)
    else this.store.clear()
  }
  setDragImage(): void {
    /* no-op */
  }
}

if (typeof globalThis.DataTransfer === 'undefined') {
  globalThis.DataTransfer = DataTransferPolyfill as unknown as typeof DataTransfer
}

/**
 * 旧版 jsdom 的 ClipboardEvent 构造器不接受 clipboardData 初始化参数,
 * 包一层把它挂到实例上。
 */
if (typeof globalThis.ClipboardEvent === 'undefined') {
  class ClipboardEventPolyfill extends Event {
    clipboardData: DataTransfer | null
    constructor(type: string, init: ClipboardEventInit = {}) {
      super(type, init)
      this.clipboardData = init.clipboardData ?? null
    }
  }
  globalThis.ClipboardEvent =
    ClipboardEventPolyfill as unknown as typeof ClipboardEvent
} else {
  // 构造器存在但丢弃 clipboardData 时, 用补丁类替换
  const probe = new globalThis.ClipboardEvent('paste', {
    clipboardData: new globalThis.DataTransfer(),
  })
  if (!probe.clipboardData) {
    class ClipboardEventPolyfill extends Event {
      clipboardData: DataTransfer | null
      constructor(type: string, init: ClipboardEventInit = {}) {
        super(type, init)
        this.clipboardData = init.clipboardData ?? null
      }
    }
    globalThis.ClipboardEvent =
      ClipboardEventPolyfill as unknown as typeof ClipboardEvent
  }
}
