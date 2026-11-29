/**
 * IndexedDB persistence for the shared GLB object library & unified AssetMemoryManager.
 *
 * Schema v2 separates:
 *   - `entries` (keyPath: 'id'): lightweight indexing & metadata only (no base64 blobs)
 *   - `blobs`   (keyPath: 'hash'): raw binary ArrayBuffer payloads deduplicated by content hash
 *
 * `indexedDB` is injectable so the logic is testable without a browser.
 */

export const DB_NAME = 'kings_lands_glb_library';
export const DB_VERSION = 2;
export const STORE = 'entries';
export const BLOB_STORE = 'blobs';

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('IndexedDB request failed'));
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export function openGlbLibraryDb(idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    if (!idb) return reject(new Error('IndexedDB is not available'));
    const r = idb.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE, { keyPath: 'hash' });
      }
    };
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

export async function idbGetAllBlobs(db) {
  if (!db?.objectStoreNames?.contains?.(BLOB_STORE)) return [];
  const tx = db.transaction(BLOB_STORE, 'readonly');
  const all = await req(tx.objectStore(BLOB_STORE).getAll());
  return Array.isArray(all) ? all : [];
}

export async function idbGetBlob(db, hash) {
  if (!hash || !db?.objectStoreNames?.contains?.(BLOB_STORE)) return null;
  const tx = db.transaction(BLOB_STORE, 'readonly');
  const rec = await req(tx.objectStore(BLOB_STORE).get(hash));
  if (!rec) return null;
  if (rec.buffer instanceof ArrayBuffer) return rec.buffer;
  if (ArrayBuffer.isView(rec.buffer)) {
    return rec.buffer.buffer.slice(rec.buffer.byteOffset, rec.buffer.byteOffset + rec.buffer.byteLength);
  }
  return null;
}

export async function idbPutBlob(db, hash, buffer) {
  if (!hash || !(buffer instanceof ArrayBuffer) || !db?.objectStoreNames?.contains?.(BLOB_STORE)) return;
  const tx = db.transaction(BLOB_STORE, 'readwrite');
  tx.objectStore(BLOB_STORE).put({
    hash,
    buffer,
    byteLength: buffer.byteLength,
    updatedAt: Date.now()
  });
  await done(tx);
}

/** Applies a metadata diff in one transaction: puts changed/new entries, deletes removed ids. */
export async function idbApplyDiff(db, puts, deleteIds) {
  if (!puts.length && !deleteIds.length) return;
  const tx = db.transaction(STORE, 'readwrite');
  const os = tx.objectStore(STORE);
  for (const e of puts) os.put(e);
  for (const id of deleteIds) os.delete(id);
  await done(tx);
}

/** Applies a binary blob diff in one transaction (`puts`: `{hash, buffer}` records). */
export async function idbApplyBlobDiff(db, puts = [], deleteHashes = []) {
  if ((!puts.length && !deleteHashes.length) || !db?.objectStoreNames?.contains?.(BLOB_STORE)) return;
  const tx = db.transaction(BLOB_STORE, 'readwrite');
  const os = tx.objectStore(BLOB_STORE);
  for (const b of puts) {
    if (!b?.hash || !(b?.buffer instanceof ArrayBuffer)) continue;
    os.put({
      hash: b.hash,
      buffer: b.buffer,
      byteLength: b.buffer.byteLength,
      updatedAt: b.updatedAt || Date.now()
    });
  }
  for (const h of deleteHashes) os.delete(h);
  await done(tx);
}

/** Cheap change signature (no deep compare of big payloads). */
export function entrySignature(e) {
  return `${e.id}|${e.name}|${e.category}|${e.detail}|${e.fitSize}|${e.addedAt}|${(e.thumbnailDataUrl || '').length}|${e.hash || ''}|${e.glbByteLength || 0}|${e.remoteUrl || ''}|${(e.glbBase64 || '').length}`;
}

