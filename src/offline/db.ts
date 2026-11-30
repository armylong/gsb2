/**
 * IndexedDB 封装：
 * - kv：保存记录、阅读位置、演示用的发布状态等结构化数据，key 为字符串
 * - blobs：配图 Blob，key 为全局资产 id（跨主题共用）
 */
const DB_NAME = 'laundry-offline-db'
const DB_VERSION = 1
const KV_STORE = 'kv'
const BLOB_STORE = 'blobs'

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE)
      if (!db.objectStoreNames.contains(BLOB_STORE)) db.createObjectStore(BLOB_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode)
        const req = fn(t.objectStore(store))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

export const kv = {
  get<T>(key: string): Promise<T | undefined> {
    return tx<T | undefined>(KV_STORE, 'readonly', (s) => s.get(key))
  },
  put<T>(key: string, value: T): Promise<IDBValidKey> {
    return tx<IDBValidKey>(KV_STORE, 'readwrite', (s) => s.put(value, key))
  },
  delete(key: string): Promise<undefined> {
    return tx<undefined>(KV_STORE, 'readwrite', (s) => s.delete(key))
  },
  async all<T>(): Promise<{ key: string; value: T }[]> {
    const db = await openDb()
    return new Promise((resolve, reject) => {
      const t = db.transaction(KV_STORE, 'readonly')
      const s = t.objectStore(KV_STORE)
      const out: { key: string; value: T }[] = []
      const req = s.openCursor()
      req.onsuccess = () => {
        const cursor = req.result
        if (cursor) {
          out.push({ key: cursor.key as string, value: cursor.value as T })
          cursor.continue()
        } else {
          resolve(out)
        }
      }
      req.onerror = () => reject(req.error)
    })
  },
}

export const blobs = {
  get(id: string): Promise<Blob | undefined> {
    return tx<Blob | undefined>(BLOB_STORE, 'readonly', (s) => s.get(id))
  },
  put(id: string, blob: Blob): Promise<IDBValidKey> {
    return tx<IDBValidKey>(BLOB_STORE, 'readwrite', (s) => s.put(blob, id))
  },
  delete(id: string): Promise<undefined> {
    return tx<undefined>(BLOB_STORE, 'readwrite', (s) => s.delete(id))
  },
}
