// The device id is a random UUID the server issues once per device. It is kept in an
// httpOnly cookie (set by the server) and mirrored here in localStorage and IndexedDB, so
// clearing just one of them doesn't make the device look new.

const KEY = 'apex_device_id';
const DB = 'apex-device';
const STORE = 'kv';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isDeviceId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(): Promise<string | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve(isDeviceId(request.result) ? request.result : null);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  }).finally(() => db.close()) as Promise<string | null>;
}

async function idbSet(id: string) {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(id, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  db.close();
}

/** Every device id this browser still remembers (normally just one). */
export async function readStoredDeviceIds(): Promise<string[]> {
  let local: string | null = null;
  try {
    local = window.localStorage.getItem(KEY);
  } catch {}
  const fromIdb = await Promise.race([idbGet(), new Promise<null>((r) => setTimeout(() => r(null), 800))]);
  return [...new Set([local, fromIdb].filter(isDeviceId).map((id) => id.toLowerCase()))];
}

export async function storeDeviceId(id: string) {
  if (!isDeviceId(id)) return;
  try {
    window.localStorage.setItem(KEY, id);
  } catch {}
  await idbSet(id);
}
