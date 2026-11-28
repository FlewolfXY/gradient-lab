/*
 * Local storage for your work. Everything stays in this browser (IndexedDB):
 *   kv/session   the piece on the stage, saved as you go, restored on the next visit
 *   pieces       the shelf (小曲集): pieces you chose to keep, each with its own copy of the picture
 * Project files (export / import) are the way to move work between browsers and devices.
 */
const NAME = 'gradient-lab', VERSION = 1;
let opening = null;
const memory = { kv: new Map(), pieces: new Map() };   // used when IndexedDB is unavailable (some private modes)

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
      const request = indexedDB.open(NAME, VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains('pieces')) db.createObjectStore('pieces', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB failed to open'));
      request.onblocked = () => reject(new Error('IndexedDB blocked'));
    }).catch(error => { opening = null; throw error; });
  }
  return opening;
}

async function run(store, mode, work) {
  let db;
  try { db = await open(); } catch { return work(null); }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let result;
    const request = work(tx.objectStore(store));
    if (request) request.onsuccess = () => { result = request.result; };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(tx.error?.name === 'QuotaExceededError'
      ? new Error('这台设备给网页的空间满了。请先导出并删除几首旧的小曲。')
      : new Error('没能写入本机存储，请检查浏览器是否允许保存数据。'));
  });
}

export const storageAvailable = () => open().then(() => true, () => false);

export function getSession() {
  return run('kv', 'readonly', store => (store ? store.get('session') : memory.kv.get('session')));
}
export function setSession(value) {
  return run('kv', 'readwrite', store => { if (store) return store.put(value, 'session'); memory.kv.set('session', value); return null; });
}
export function clearSession() {
  return run('kv', 'readwrite', store => { if (store) return store.delete('session'); memory.kv.delete('session'); return null; });
}

/** Shelf entries, newest first. */
export async function listPieces() {
  const all = await run('pieces', 'readonly', store => (store ? store.getAll() : [...memory.pieces.values()]));
  return (all || []).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}
export function getPiece(id) {
  return run('pieces', 'readonly', store => (store ? store.get(id) : memory.pieces.get(id)));
}
/** @param entry {{id, piece, image: string|null, thumb: string, savedAt: number}} */
export async function savePiece(entry) {
  await run('pieces', 'readwrite', store => { if (store) return store.put(entry); memory.pieces.set(entry.id, entry); return null; });
  // Ask the browser not to evict the shelf under storage pressure (it may say no).
  try { await navigator.storage?.persist?.(); } catch { /* optional */ }
}
export function deletePiece(id) {
  return run('pieces', 'readwrite', store => { if (store) return store.delete(id); memory.pieces.delete(id); return null; });
}

const MAX_AUTO = 6;
/**
 * Keep a copy of work that is about to leave the stage. It gets its own id (so it never overwrites
 * something you saved on purpose) and only the newest few automatic copies are kept.
 */
export async function keepAutomatically({ piece, image, thumb }) {
  const id = `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  await savePiece({ id, piece: { ...piece, id }, image, thumb, savedAt: Date.now(), auto: true });
  const stale = (await listPieces()).filter(entry => entry.auto).slice(MAX_AUTO);
  for (const entry of stale) await deletePiece(entry.id);
  return id;
}
