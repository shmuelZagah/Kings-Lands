/**
 * Unified Object & Model Memory Manager (src/data/assetMemoryManager.js)
 *
 * Single Source of Truth across:
 *   - Animation Lab & Studio (`studioGearAndPose.js`, `buildingGlbLibrary.js`, `buildingGlbRender.js`)
 *   - Map Generator & Editor (`mapStateManager.js`, `mapEditorApp.js`)
 *   - Game Renderer & Units/Buildings Lab (`modelFactory.js`, `buildingModelFactory.js`, `modelProvider.js`)
 *
 * Architecture:
 *   - All binary 3D model payloads (`ArrayBuffer`) live strictly in LOCAL storage (RAM + IndexedDB `blobs` store).
 *   - `localStorage`, IndexedDB `entries`, and Cloud Index manifests store ONLY lightweight metadata & hashes
 *     (`id`, `name`, `category`, `hash`, `glbByteLength`, `fitSize`, `triangles`, `originalTriangles`,
 *      `detail`, `thumbnailDataUrl`, `remoteUrl`, `indexUrl`, `etag`, `addedAt`).
 *   - Cloud-indexed models are resolved on demand in order:
 *       RAM binary cache -> IndexedDB `blobs` -> inline `glbBase64` (cached locally once) -> `remoteUrl`/`indexUrl` fetch (cached locally in IDB).
 *   - All Three.js geometries, materials, pattern textures, ring geometries, and fitted GLB templates
 *     share one unified runtime memory pool across the entire application.
 */

import {
  idbGetAllBlobs,
  idbGetBlob,
  idbPutBlob,
  idbApplyBlobDiff
} from '../tools/studio/glbLibraryIdb.js';

export function arrayBufferToBase64(buffer) {
  if (!buffer) return '';
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

export function base64ToArrayBuffer(base64) {
  if (!base64 || typeof base64 !== 'string') return null;
  if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
    const buf = Buffer.from(base64, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes.buffer;
}

/** Deterministic 64-bit FNV-1a content hash for binary ArrayBuffers (no crypto API async overhead). */
export function computeBufferHash(buffer) {
  if (!buffer) return '';
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (b + (i & 255)) & 255;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `glb_${bytes.byteLength}_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export function stripAssetToMetadata(raw, { keepInlineBase64 = false, stripFallbackMesh = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  const metaKeys = [
    'id',
    'ref',
    'name',
    'category',
    'kind',
    'type',
    'hash',
    'assetHash',
    'glbByteLength',
    'fitSize',
    'originalTriangles',
    'triangles',
    'detail',
    'customBudget',
    'remoteUrl',
    'indexUrl',
    'etag',
    'thumbnailDataUrl',
    'addedAt',
    'sizeWarning'
  ];
  for (const k of metaKeys) {
    if (raw[k] !== undefined && raw[k] !== '') {
      out[k] = raw[k];
    }
  }
  if (!out.hash && out.assetHash) out.hash = out.assetHash;
  if (!stripFallbackMesh) {
    if (Array.isArray(raw.vertices)) out.vertices = raw.vertices;
    if (Array.isArray(raw.faces)) out.faces = raw.faces;
    if (Array.isArray(raw.colors)) out.colors = raw.colors;
    if (Array.isArray(raw.parts)) out.parts = raw.parts;
    if (raw.dataUrl) out.dataUrl = raw.dataUrl;
  }
  if (keepInlineBase64 && typeof raw.glbBase64 === 'string' && raw.glbBase64) {
    out.glbBase64 = raw.glbBase64;
  }
  return out;
}

export class AssetMemoryManager {
  constructor() {
    // Local binary storage caches
    this._binaryCache = new Map();     // hash -> ArrayBuffer
    this._b64Cache = new Map();        // hash -> string (lazy encoded on demand)
    this._idToHash = new Map();        // id | ref -> hash
    this._indexMeta = new Map();       // id -> normalized cloud/index metadata entry
    this._inFlightFetches = new Map(); // cacheKey -> Promise<ArrayBuffer|null>

    // IndexedDB persistence queue
    this._db = null;
    this._pendingBlobPuts = new Map(); // hash -> { hash, buffer, updatedAt }
    this._idbQueue = Promise.resolve();
    this._lastIdbError = '';

    // Single shared Three.js runtime caches (used across Game, Map Editor, Studio & UI Labs)
    this.geometries = new Map();
    this.materials = new Map();
    this.ringGeometries = new Map();
    this.patternTextures = new Map();
    this.glbTemplates = new Map();
    this.glbPromises = new Map();
    this.gltfAssetCache = new Map();
    this._assetIdToTemplateKeys = new Map(); // assetId|hash -> Set<cacheKey>
  }

  /** Attaches the IndexedDB v2 database and hydrates existing binary blobs into RAM. */
  async bindIdb(db) {
    if (!db) return;
    this._db = db;
    try {
      const blobs = await idbGetAllBlobs(db);
      for (const rec of blobs) {
        if (!rec?.hash) continue;
        const buf = rec.buffer instanceof ArrayBuffer
          ? rec.buffer
          : ArrayBuffer.isView(rec.buffer)
            ? rec.buffer.buffer.slice(rec.buffer.byteOffset, rec.buffer.byteOffset + rec.buffer.byteLength)
            : null;
        if (buf && !this._binaryCache.has(rec.hash)) {
          this._binaryCache.set(rec.hash, buf);
        }
      }
      if (this._pendingBlobPuts.size > 0) {
        const pending = [...this._pendingBlobPuts.values()];
        this._pendingBlobPuts.clear();
        await this._queueBlobDiff(pending, []);
      }
    } catch (err) {
      this._lastIdbError = err?.message || String(err);
    }
  }

  _queueBlobDiff(puts = [], deleteHashes = []) {
    if (!this._db || (!puts.length && !deleteHashes.length)) return Promise.resolve();
    this._idbQueue = this._idbQueue
      .then(() => idbApplyBlobDiff(this._db, puts, deleteHashes))
      .then(() => { this._lastIdbError = ''; })
      .catch((err) => { this._lastIdbError = err?.message || String(err); });
    return this._idbQueue;
  }

  flushIdb() {
    return this._idbQueue;
  }

  resolveHash(assetOrRef) {
    if (!assetOrRef) return '';
    if (typeof assetOrRef === 'string') {
      return this._binaryCache.has(assetOrRef)
        ? assetOrRef
        : (this._idToHash.get(assetOrRef) || '');
    }
    return (
      assetOrRef.hash ||
      assetOrRef.assetHash ||
      (assetOrRef.id && this._idToHash.get(assetOrRef.id)) ||
      (assetOrRef.ref && this._idToHash.get(assetOrRef.ref)) ||
      ''
    );
  }

  hasBinary(assetOrRef) {
    const hash = this.resolveHash(assetOrRef);
    return Boolean(hash && this._binaryCache.has(hash));
  }

  getBinarySync(assetOrRef) {
    const hash = this.resolveHash(assetOrRef);
    return hash ? (this._binaryCache.get(hash) || null) : null;
  }

  getBase64Sync(assetOrRef) {
    const hash = this.resolveHash(assetOrRef);
    if (!hash) return '';
    if (this._b64Cache.has(hash)) return this._b64Cache.get(hash);
    const buf = this._binaryCache.get(hash);
    if (!buf) return '';
    const b64 = arrayBufferToBase64(buf);
    this._b64Cache.set(hash, b64);
    return b64;
  }

  registerMetadata(meta = {}) {
    if (!meta || typeof meta !== 'object') return null;
    const id = String(meta.id || meta.ref || meta.hash || '').trim();
    if (!id) return null;
    const prev = this._indexMeta.get(id) || {};
    const clean = stripAssetToMetadata({ ...prev, ...meta, id });
    if (!clean) return null;
    this._indexMeta.set(id, clean);
    if (clean.hash) {
      this._idToHash.set(id, clean.hash);
      if (clean.ref) this._idToHash.set(String(clean.ref), clean.hash);
    }
    return clean;
  }

  registerBinary(arrayBuffer, meta = {}) {
    if (!arrayBuffer) return null;
    const buf = arrayBuffer instanceof ArrayBuffer
      ? arrayBuffer
      : ArrayBuffer.isView(arrayBuffer)
        ? arrayBuffer.buffer.slice(arrayBuffer.byteOffset, arrayBuffer.byteOffset + arrayBuffer.byteLength)
        : null;
    if (!buf || buf.byteLength === 0) return null;

    const hash = (typeof meta.hash === 'string' && meta.hash) ? meta.hash : computeBufferHash(buf);
    const isNewBinary = !this._binaryCache.has(hash);
    if (isNewBinary) {
      this._binaryCache.set(hash, buf);
      if (this._db) {
        this._queueBlobDiff([{ hash, buffer: buf, updatedAt: Date.now() }], []);
      } else {
        this._pendingBlobPuts.set(hash, { hash, buffer: buf, updatedAt: Date.now() });
      }
    }

    const id = meta.id || meta.ref;
    if (id) this._idToHash.set(String(id), hash);
    if (meta.ref) this._idToHash.set(String(meta.ref), hash);

    this.registerMetadata({
      ...meta,
      id: id || hash,
      hash,
      glbByteLength: buf.byteLength
    });

    return { hash, byteLength: buf.byteLength, buffer: buf };
  }

  registerBase64(base64, meta = {}) {
    if (!base64 || typeof base64 !== 'string') return null;
    const buf = base64ToArrayBuffer(base64);
    if (!buf || buf.byteLength === 0) return null;
    const res = this.registerBinary(buf, meta);
    if (res && !this._b64Cache.has(res.hash)) {
      this._b64Cache.set(res.hash, base64);
    }
    return res;
  }

  deleteBinary(hash) {
    if (!hash) return false;
    const existed = this._binaryCache.delete(hash);
    this._b64Cache.delete(hash);
    this._pendingBlobPuts.delete(hash);
    for (const [k, h] of this._idToHash.entries()) {
      if (h === hash) this._idToHash.delete(k);
    }
    this.invalidateAsset(hash);
    if (this._db && existed) {
      this._queueBlobDiff([], [hash]);
    }
    return existed;
  }

  /**
   * Resolves a model binary `ArrayBuffer` locally first, falling back cleanly to Cloud Index URL fetch:
   *   1. Direct `asset.glbBuffer`
   *   2. RAM `_binaryCache` (keyed by `hash` or mapped `id`/`ref`)
   *   3. Local IndexedDB `'blobs'` store (promotes into RAM)
   *   4. Inline `asset.glbBase64` (decoded once, stored in RAM + IndexedDB `'blobs'`)
   *   5. Remote `remoteUrl` / `indexUrl` (fetched once with deduplicated in-flight promise, then stored in RAM + IDB)
   */
  async resolveModelBuffer(assetOrRef, { fetchFn = null } = {}) {
    if (!assetOrRef) return null;

    if (typeof assetOrRef === 'object' && assetOrRef.glbBuffer instanceof ArrayBuffer && assetOrRef.glbBuffer.byteLength > 0) {
      this.registerBinary(assetOrRef.glbBuffer, assetOrRef);
      return assetOrRef.glbBuffer;
    }

    const id = typeof assetOrRef === 'string'
      ? assetOrRef
      : String(assetOrRef.id || assetOrRef.ref || '').trim();
    const meta = id ? this._indexMeta.get(id) : null;
    const hash = this.resolveHash(assetOrRef) || meta?.hash || '';

    // 1. RAM cache
    if (hash && this._binaryCache.has(hash)) {
      const buf = this._binaryCache.get(hash);
      if (id && !this._idToHash.has(id)) this._idToHash.set(id, hash);
      return buf;
    }

    // 2. IndexedDB local binary blob store
    if (hash && this._db) {
      try {
        const idbBuf = await idbGetBlob(this._db, hash);
        if (idbBuf && idbBuf.byteLength > 0) {
          this._binaryCache.set(hash, idbBuf);
          if (id) this._idToHash.set(id, hash);
          return idbBuf;
        }
      } catch (err) {
        this._lastIdbError = err?.message || String(err);
      }
    }

    // 3. Inline base64 migration path
    if (typeof assetOrRef === 'object' && typeof assetOrRef.glbBase64 === 'string' && assetOrRef.glbBase64.length > 0) {
      const reg = this.registerBase64(assetOrRef.glbBase64, assetOrRef);
      if (reg?.buffer) {
        if (!assetOrRef.hash) assetOrRef.hash = reg.hash;
        if (!assetOrRef.glbByteLength) assetOrRef.glbByteLength = reg.byteLength;
        return reg.buffer;
      }
    }

    // 4. Remote Cloud Index binary fetch (download ONCE, cache in IndexedDB forever after)
    const remoteUrl = (typeof assetOrRef === 'object' ? (assetOrRef.remoteUrl || assetOrRef.indexUrl) : '') ||
      meta?.remoteUrl ||
      meta?.indexUrl ||
      '';
    const fetcher = fetchFn || globalThis.fetch;
    if (!remoteUrl || typeof fetcher !== 'function') return null;

    const flightKey = hash || remoteUrl;
    if (this._inFlightFetches.has(flightKey)) {
      return this._inFlightFetches.get(flightKey);
    }

    const promise = (async () => {
      try {
        const resp = await fetcher(remoteUrl);
        if (!resp || !resp.ok) return null;
        const arrBuf = await resp.arrayBuffer();
        if (!arrBuf || arrBuf.byteLength === 0) return null;
        const metaPayload = typeof assetOrRef === 'object' ? { ...meta, ...assetOrRef } : { ...(meta || {}), id };
        const reg = this.registerBinary(arrBuf, {
          ...metaPayload,
          hash: hash || computeBufferHash(arrBuf),
          remoteUrl
        });
        if (this._db && reg) {
          await idbPutBlob(this._db, reg.hash, reg.buffer);
        }
        return reg?.buffer || arrBuf;
      } catch (err) {
        console.warn('[AssetMemoryManager] Failed to fetch remote indexed model:', remoteUrl, err);
        return null;
      } finally {
        this._inFlightFetches.delete(flightKey);
      }
    })();

    this._inFlightFetches.set(flightKey, promise);
    return promise;
  }

  /**
   * Syncs a Cloud Asset Index manifest (`{ assets: [...] }`, array, or manifest JSON URL) into metadata storage.
   * Only metadata + `hash` + `remoteUrl` are indexed; zero binary GLBs are eagerly fetched until needed.
   */
  async syncCloudIndex(manifestOrUrl, { fetchFn = null } = {}) {
    let manifest = manifestOrUrl;
    if (typeof manifestOrUrl === 'string') {
      const fetcher = fetchFn || globalThis.fetch;
      if (typeof fetcher !== 'function') throw new Error('fetch is unavailable for cloud index URL');
      const resp = await fetcher(manifestOrUrl);
      if (!resp || !resp.ok) throw new Error(`Cloud index fetch failed (${resp?.status || 'network'})`);
      manifest = await resp.json();
    }
    const items = Array.isArray(manifest)
      ? manifest
      : Array.isArray(manifest?.assets)
        ? manifest.assets
        : [];
    let indexedCount = 0;
    const saved = [];
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      // Never retain inline base64 inside cloud index records unless explicitly hydrating local cache
      if (raw.glbBase64) {
        this.registerBase64(raw.glbBase64, raw);
      }
      const meta = this.registerMetadata(raw);
      if (meta) {
        indexedCount++;
        saved.push(meta);
      }
    }
    return { indexedCount, items: saved };
  }

  /** Exports lightweight cloud metadata index (strictly stripped of inline binary/base64 payloads). */
  exportAssetIndex(entries = null) {
    const list = Array.isArray(entries) ? entries : [...this._indexMeta.values()];
    return {
      version: 1,
      exportedAt: Date.now(),
      assets: list
        .map((e) => stripAssetToMetadata(e, { keepInlineBase64: false, stripFallbackMesh: true }))
        .filter(Boolean)
    };
  }

  getIndexEntries() {
    return [...this._indexMeta.values()];
  }

  getIndexEntry(idOrHash) {
    if (!idOrHash) return null;
    if (this._indexMeta.has(idOrHash)) return this._indexMeta.get(idOrHash);
    for (const entry of this._indexMeta.values()) {
      if (entry.hash === idOrHash) return entry;
    }
    return null;
  }

  // ---- Unified Three.js Runtime Memory Cache APIs ----

  getGeometry(key, factoryFn = null) {
    if (this.geometries.has(key)) return this.geometries.get(key);
    if (typeof factoryFn !== 'function') return null;
    const geom = factoryFn();
    if (geom) this.geometries.set(key, geom);
    return geom;
  }

  getMaterial(key, factoryFn = null) {
    if (this.materials.has(key)) return this.materials.get(key);
    if (typeof factoryFn !== 'function') return null;
    const mat = factoryFn();
    if (mat) this.materials.set(key, mat);
    return mat;
  }

  getRingGeometry(key, factoryFn = null) {
    if (this.ringGeometries.has(key)) return this.ringGeometries.get(key);
    if (typeof factoryFn !== 'function') return null;
    const geom = factoryFn();
    if (geom) this.ringGeometries.set(key, geom);
    return geom;
  }

  getPatternTexture(key) {
    return this.patternTextures.get(key) || null;
  }

  setPatternTexture(key, texture) {
    if (key && texture) this.patternTextures.set(key, texture);
    return texture;
  }

  trackTemplateKey(assetIdOrHash, cacheKey) {
    if (!assetIdOrHash || !cacheKey) return;
    let set = this._assetIdToTemplateKeys.get(assetIdOrHash);
    if (!set) {
      set = new Set();
      this._assetIdToTemplateKeys.set(assetIdOrHash, set);
    }
    set.add(cacheKey);
  }

  getGlbTemplate(cacheKey) {
    return this.glbTemplates.get(cacheKey) || null;
  }

  setGlbTemplate(cacheKey, template, aliases = []) {
    if (!cacheKey || !template) return template;
    this.glbTemplates.set(cacheKey, template);
    this.trackTemplateKey(cacheKey, cacheKey);
    for (const a of aliases) {
      if (a) this.trackTemplateKey(String(a), cacheKey);
    }
    return template;
  }

  getGlbPromise(cacheKey) {
    return this.glbPromises.get(cacheKey) || null;
  }

  setGlbPromise(cacheKey, promise, aliases = []) {
    if (!cacheKey || !promise) return promise;
    this.glbPromises.set(cacheKey, promise);
    this.trackTemplateKey(cacheKey, cacheKey);
    for (const a of aliases) {
      if (a) this.trackTemplateKey(String(a), cacheKey);
    }
    return promise;
  }

  deleteGlbPromise(cacheKey) {
    this.glbPromises.delete(cacheKey);
  }

  invalidateAsset(idOrHash) {
    if (!idOrHash) return;
    const keySet = this._assetIdToTemplateKeys.get(idOrHash);
    if (keySet) {
      for (const ck of keySet) {
        this.glbTemplates.delete(ck);
        this.glbPromises.delete(ck);
      }
      this._assetIdToTemplateKeys.delete(idOrHash);
    }
    this.glbTemplates.delete(idOrHash);
    this.glbPromises.delete(idOrHash);
    this.geometries.delete(`glb_${idOrHash}`);
  }

  invalidateGeometryPrefix(prefix) {
    if (!prefix) return;
    for (const [key, geo] of this.geometries.entries()) {
      if (String(key).startsWith(prefix)) {
        try { geo?.dispose?.(); } catch (_) {}
        this.geometries.delete(key);
      }
    }
  }

  getMemoryStats() {
    let binaryBytes = 0;
    for (const buf of this._binaryCache.values()) {
      binaryBytes += buf?.byteLength || 0;
    }
    return {
      binaryCount: this._binaryCache.size,
      binaryBytes,
      base64CachedCount: this._b64Cache.size,
      indexCount: this._indexMeta.size,
      geometryCount: this.geometries.size,
      materialCount: this.materials.size,
      ringGeometryCount: this.ringGeometries.size,
      patternTextureCount: this.patternTextures.size,
      glbTemplateCount: this.glbTemplates.size,
      gltfAssetCount: this.gltfAssetCache.size
    };
  }
}

export const assetMemoryManager = new AssetMemoryManager();
