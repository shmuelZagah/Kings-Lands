/**
 * IndexedDB persistence for the shared GLB object library.
 *
 * Why: the library used to live in one localStorage key (~5 MB for the WHOLE site, shared with maps and the data registry),
 * so two or three textured models filled it ("exceeded the quota"). IndexedDB has hundreds of MB.
 * The library API stays synchronous: an in-memory cache is the source for reads, IndexedDB is written behind it (serialised).
 * `indexedDB` is injectable so the logic is testable without a browser.
 */

const DB_NAME = 'kings_lands_glb_library';
const STORE = 'entries';

function req(r) {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error || new Error('IndexedDB request failed')); });
}
function done(tx) {
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed')); tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted')); });
}

export function openGlbLibraryDb(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) return reject(new Error('IndexedDB is not available'));
    const r = idb.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'id' }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('Could not open IndexedDB'));
    r.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
  });
}

export async function idbGetAllEntries(db) {
  const tx = db.transaction(STORE, 'readonly');
  const all = await req(tx.objectStore(STORE).getAll());
  return Array.isArray(all) ? all : [];
}

/** Applies a diff in one transaction: puts the changed/new entries, deletes the removed ids. */
export async function idbApplyDiff(db, puts, deleteIds) {
  if (!puts.length && !deleteIds.length) return;
  const tx = db.transaction(STORE, 'readwrite');
  const os = tx.objectStore(STORE);
  for (const e of puts) os.put(e);
  for (const id of deleteIds) os.delete(id);
  await done(tx);
}

/** Cheap change signature (no deep compare of the big base64 string). */
export function entrySignature(e) {
  return `${e.id}|${e.name}|${e.category}|${e.detail}|${e.fitSize}|${e.addedAt}|${(e.thumbnailDataUrl || '').length}|${(e.glbBase64 || '').length}`;
}
