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

export function claimOnce(key: string): Promise<boolean> {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('agentpad-roster', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kv')
      req.onerror = () => resolve(false)
      req.onsuccess = () => {
        try {
          const db = req.result, tx = db.transaction('kv', 'readwrite'), store = tx.objectStore('kv')
          let claimed = false
          const read = store.get(key)
          read.onsuccess = () => { if (read.result === undefined) { store.put(true, key); claimed = true } }
          tx.oncomplete = () => { db.close(); resolve(claimed) }
          tx.onabort = tx.onerror = () => { db.close(); resolve(false) }
        } catch { req.result.close(); resolve(false) }
      }
    } catch { resolve(false) }
  })
}

// Acknowledgement requires a committed transaction, not just an IDB request success.
export function putCommitted(key: string, value: unknown): Promise<boolean> {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('agentpad-roster', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kv')
      req.onerror = () => resolve(false)
      req.onsuccess = () => {
        try {
          const db = req.result
          const tx = db.transaction('kv', 'readwrite')
          tx.oncomplete = () => { db.close(); resolve(true) }
          tx.onabort = tx.onerror = () => { db.close(); resolve(false) }
          tx.objectStore('kv').put(value, key)
        } catch { req.result.close(); resolve(false) }
      }
    } catch { resolve(false) }
  })
}
