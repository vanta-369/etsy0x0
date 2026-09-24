// Tiny IndexedDB wrapper for storing large image blobs
// Replaces localStorage for mockup/design data (avoids 5MB quota)

const DB_NAME    = 'etsycratch'
const DB_VERSION = 4
const STORES     = ['mockups', 'designs', 'placements', 'composites', 'injected', 'sections'] as const

type StoreName = typeof STORES[number]

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      STORES.forEach(s => { if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s) })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror   = () => reject(req.error)
  })
}

export async function dbGet<T>(store: StoreName, key: string): Promise<T | undefined> {
  const db  = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror   = () => reject(req.error)
  })
}

export async function dbSet(store: StoreName, key: string, value: unknown): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).put(value, key)
    req.onsuccess = () => resolve()
    req.onerror   = () => reject(req.error)
  })
}

export async function dbDel(store: StoreName, key: string): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readwrite').objectStore(store).delete(key)
    req.onsuccess = () => resolve()
    req.onerror   = () => reject(req.error)
  })
}

export async function dbGetAll<T>(store: StoreName): Promise<T[]> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(store, 'readonly').objectStore(store).getAll()
    req.onsuccess = () => resolve(req.result)
    req.onerror   = () => reject(req.error)
  })
}

// Convenience: store entire array under a single key
export async function dbSaveArray(store: StoreName, value: unknown): Promise<void> {
  return dbSet(store, '__all', value)
}

export async function dbLoadArray<T>(store: StoreName): Promise<T[]> {
  return (await dbGet<T[]>(store, '__all')) ?? []
}
