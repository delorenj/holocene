// Shared owner of the existing Pad IndexedDB key/value store.
export function rosterDb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('agentpad-roster', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kv')
      req.onerror = () => resolve(null)
      req.onsuccess = () => {
        try {
          const r = fn(req.result.transaction('kv', mode).objectStore('kv'))
          r.onsuccess = () => resolve(r.result)
          r.onerror = () => resolve(null)
        } catch { resolve(null) }
      }
    } catch { resolve(null) }
  })
}
