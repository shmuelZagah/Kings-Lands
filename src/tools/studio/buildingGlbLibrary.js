/**
 * Reusable GLB part library & Building Primitive catalog for Studio Rig mode.
 *
 * Pure helpers (library persistence, categorization, decimation budget math, primitive catalog)
 * require no DOM globals so they can be verified cleanly in Node.
 */

import * as THREE from 'three';
import {
  openGlbLibraryDb,
  idbGetAllEntries,
  idbApplyDiff,
  entrySignature
} from './glbLibraryIdb.js';
import {
  assetMemoryManager,
  stripAssetToMetadata
} from '../../data/assetMemoryManager.js';

export const GLB_LIBRARY_STORAGE_KEY = 'kings_lands_studio_glb_library_v1';

export const DEFAULT_GLB_CATEGORIES = Object.freeze([
  'Roofs',
  'Walls',
  'Props',
  'Weapons',
  'General'
]);

/** Matches Skin/Building polygon reduction budgets in `src/tools/studio/studioImport.js`. */
export const BUILDING_DETAIL_BUDGETS = Object.freeze({
  low: 4000,
  medium: 9000,
  high: 16000
});

/** One list of model-quality choices, used by the animation lab, the map editor import and the placed-object panel. */
export const DETAIL_OPTIONS = Object.freeze([
  { id: 'original', label: 'Original' },
  { id: 'high', label: 'High · 16,000' },
  { id: 'medium', label: 'Medium · 9,000' },
  { id: 'low', label: 'Low · 4,000' },
  { id: 'custom', label: 'Custom' }
]);

/** <option> tags for a quality dropdown (`custom` only where a triangle budget field exists). */
export function detailOptionsHtml(current = 'original', { custom = true, prefix = '' } = {}) {
  return DETAIL_OPTIONS.filter((o) => custom || o.id !== 'custom')
    .map((o) => `<option value="${o.id}" ${(current || 'original') === o.id ? 'selected' : ''}>${prefix}${o.label}</option>`).join('');
}

export const PRIMITIVE_SHAPES = Object.freeze([
  { shape: 'box', label: 'Box', icon: '⬜', defaultSize: [1, 1, 1] },
  { shape: 'sphere', label: 'Sphere', icon: '⚪', defaultSize: [0.55, 16, 12] },
  { shape: 'cylinder', label: 'Cylinder', icon: '🛢', defaultSize: [0.5, 1.2, 16] },
  { shape: 'cone', label: 'Cone', icon: '🔺', defaultSize: [0.6, 1.2, 16] },
  { shape: 'prism', label: 'Triangular Prism', icon: '⛺', defaultSize: [1.1, 0.9, 1.4] },
  { shape: 'pyramid', label: 'Pyramid', icon: '🏛', defaultSize: [0.75, 1.2, 4] }
]);

export function normalizeGlbCategory(raw) {
  const clean = String(raw ?? '').trim().replace(/\s+/g, ' ');
  return clean || 'General';
}

export function resolveBuildingGlbBudget(detail = 'medium', custom = '') {
  const c = Number(custom);
  if (Number.isFinite(c) && c >= 200) {
    return Math.min(40000, Math.round(c));
  }
  return BUILDING_DETAIL_BUDGETS[detail] || BUILDING_DETAIL_BUDGETS.medium;
}

export function getPrimitiveDef(shape) {
  return PRIMITIVE_SHAPES.find((p) => p.shape === shape) || PRIMITIVE_SHAPES[0];
}

export function createPrimitiveGeometry(prim) {
  const shape = prim?.shape || 'box';
  const sz = Array.isArray(prim?.size) ? prim.size : getPrimitiveDef(shape).defaultSize;
  let geo;
  let centerY = 0.5;

  if (shape === 'sphere') {
    const rad = Math.max(0.05, Number(sz[0]) || 0.55);
    geo = new THREE.SphereGeometry(rad, Math.max(8, Number(sz[1]) | 0 || 16), Math.max(6, Number(sz[2]) | 0 || 12));
    centerY = rad;
  } else if (shape === 'cylinder') {
    const rad = Math.max(0.05, Number(sz[0]) || 0.5);
    const h = Math.max(0.05, Number(sz[1]) || 1.2);
    geo = new THREE.CylinderGeometry(rad, rad, h, Math.max(6, Number(sz[2]) | 0 || 16));
    centerY = h * 0.5;
  } else if (shape === 'cone') {
    const rad = Math.max(0.05, Number(sz[0]) || 0.6);
    const h = Math.max(0.05, Number(sz[1]) || 1.2);
    geo = new THREE.ConeGeometry(rad, h, Math.max(6, Number(sz[2]) | 0 || 16));
    centerY = h * 0.5;
  } else if (shape === 'pyramid') {
    const rad = Math.max(0.05, Number(sz[0]) || 0.75);
    const h = Math.max(0.05, Number(sz[1]) || 1.2);
    geo = new THREE.ConeGeometry(rad, h, 4);
    geo.rotateY(Math.PI / 4);
    centerY = h * 0.5;
  } else if (shape === 'prism') {
    const w = Math.max(0.05, Number(sz[0]) || 1.1);
    const h = Math.max(0.05, Number(sz[1]) || 0.9);
    const d = Math.max(0.05, Number(sz[2]) || 1.4);
    const shp = new THREE.Shape();
    shp.moveTo(-w * 0.5, 0);
    shp.lineTo(w * 0.5, 0);
    shp.lineTo(0, h);
    shp.closePath();
    geo = new THREE.ExtrudeGeometry(shp, { depth: d, bevelEnabled: false });
    geo.translate(0, 0, -d * 0.5);
    centerY = 0;
  } else {
    const w = Math.max(0.05, Number(sz[0]) || 1);
    const h = Math.max(0.05, Number(sz[1]) || 1);
    const d = Math.max(0.05, Number(sz[2]) || 1);
    geo = new THREE.BoxGeometry(w, h, d);
    centerY = h * 0.5;
  }

  return { geometry: geo, yOffset: centerY };
}

function getStorage(storageOverride) {
  if (storageOverride !== undefined) return storageOverride;
  try {
    return typeof window !== 'undefined' ? window.localStorage : globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function attachLazyBase64Getter(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  Object.defineProperty(entry, 'glbBase64', {
    enumerable: false,
    configurable: true,
    get() {
      return assetMemoryManager.getBase64Sync(this.hash || this.id) || '';
    }
  });
  return entry;
}

function toIndexRecord(entry) {
  return stripAssetToMetadata(entry, { keepInlineBase64: false, stripFallbackMesh: true });
}

function sanitizeLibraryEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || `lib_${Date.now().toString(36)}`).trim();
  if (!id) return null;

  let hash = typeof raw.hash === 'string' ? raw.hash : (typeof raw.assetHash === 'string' ? raw.assetHash : '');
  let glbByteLength = Math.max(0, Number(raw.glbByteLength) || 0);

  if (raw.glbBuffer instanceof ArrayBuffer && raw.glbBuffer.byteLength > 0) {
    const reg = assetMemoryManager.registerBinary(raw.glbBuffer, { ...raw, id, hash });
    if (reg) {
      hash = reg.hash;
      glbByteLength = reg.byteLength;
    }
  } else if (typeof raw.glbBase64 === 'string' && raw.glbBase64.length > 0) {
    const reg = assetMemoryManager.registerBase64(raw.glbBase64, { ...raw, id, hash });
    if (reg) {
      hash = reg.hash;
      glbByteLength = reg.byteLength;
    }
  }

  const remoteUrl = typeof raw.remoteUrl === 'string' ? raw.remoteUrl.trim() : '';
  const indexUrl = typeof raw.indexUrl === 'string' ? raw.indexUrl.trim() : '';
  if (!hash && !remoteUrl && !indexUrl) return null;

  const entry = {
    id,
    name: String(raw.name || id).trim() || id,
    category: normalizeGlbCategory(raw.category),
    hash,
    glbByteLength,
    fitSize: Math.max(0.1, Number(raw.fitSize) || 4),
    originalTriangles: Math.max(0, Number(raw.originalTriangles) || 0),
    triangles: Math.max(0, Number(raw.triangles) || 0),
    detail: raw.detail || 'original',
    ...(remoteUrl ? { remoteUrl } : {}),
    ...(indexUrl ? { indexUrl } : {}),
    ...(raw.etag ? { etag: String(raw.etag) } : {}),
    thumbnailDataUrl: typeof raw.thumbnailDataUrl === 'string' ? raw.thumbnailDataUrl : '',
    addedAt: Number(raw.addedAt) || Date.now()
  };

  assetMemoryManager.registerMetadata(entry);
  return attachLazyBase64Getter(entry);
}

// ---- Storage backends -------------------------------------------------------------------------------------------
// 1. IndexedDB v2 (default in browser): metadata entries in `'entries'`, raw ArrayBuffers in `'blobs'`.
//    `initGlbLibrary()` loads blobs into AssetMemoryManager, migrates any legacy base64 entries -> `'blobs'`,
//    and clears old `localStorage` blobs automatically.
// 2. Passed `storageOverride` (tests) or no IndexedDB: metadata index stored in `storageOverride`, binaries in AssetMemoryManager.
const _memoryLibrary = new Map();   // storage object -> entries (localStorage backend, when write was refused)
let _idbState = null;               // { db, cache: entry[], sigs: Map<id, sig>, queue: Promise, lastError }
let _initPromise = null;
let _lastIdbError = '';

export function glbLibraryBackend() { return _idbState ? 'indexeddb' : 'localstorage'; }
export function glbLibraryLastError() { return _lastIdbError || _idbState?.lastError || ''; }

function readLocalStorageEntries(storage) {
  try {
    const raw = storage?.getItem(GLB_LIBRARY_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(sanitizeLibraryEntry).filter(Boolean) : [];
  } catch { return []; }
}

/** Opens IndexedDB v2 library & binds AssetMemoryManager (idempotent). */
export function initGlbLibrary(options = {}) {
  if (_initPromise && !options.force) return _initPromise;
  _initPromise = (async () => {
    try {
      const db = await openGlbLibraryDb(options.indexedDB);
      await assetMemoryManager.bindIdb(db);
      const rawStored = await idbGetAllEntries(db);
      const stored = rawStored.map(sanitizeLibraryEntry).filter(Boolean);
      const hadLegacyInlineBase64 = rawStored.some((e) => typeof e?.glbBase64 === 'string' && e.glbBase64.length > 0);

      const storage = options.storage !== undefined ? options.storage : getStorage();
      const old = readLocalStorageEntries(storage);
      const ids = new Set(stored.map((e) => e.id));
      const hashes = new Set(stored.map((e) => e.hash).filter(Boolean));
      const migrate = old.filter((e) => !ids.has(e.id) && (!e.hash || !hashes.has(e.hash)));

      const allEntries = [...stored, ...migrate];
      const state = { db, cache: allEntries, sigs: new Map(), queue: Promise.resolve(), lastError: '' };

      // Strip legacy inline base64 from 'entries' store once migrated into 'blobs'
      const puts = [];
      for (const e of stored) {
        const clean = toIndexRecord(e);
        state.sigs.set(e.id, entrySignature(clean));
      }
      if (hadLegacyInlineBase64 || migrate.length) {
        for (const e of allEntries) {
          const clean = toIndexRecord(e);
          puts.push(clean);
          state.sigs.set(e.id, entrySignature(clean));
        }
        await idbApplyDiff(db, puts, []);
        await assetMemoryManager.flushIdb();
      }
      if (old.length) {
        try { storage.removeItem(GLB_LIBRARY_STORAGE_KEY); } catch { /* ignore */ }
      }
      _idbState = state;
      return true;
    } catch (err) {
      _lastIdbError = err?.message || String(err);
      return false;
    }
  })();
  return _initPromise;
}

// Start loading as soon as the module is used in a browser; UIs re-render when `initGlbLibrary()` resolves.
if (typeof window !== 'undefined' && typeof indexedDB !== 'undefined') initGlbLibrary();

function idbPersist(normalized) {
  const st = _idbState;
  st.cache = normalized;
  const cleanList = normalized.map((e) => toIndexRecord(e));
  const next = new Map(cleanList.map((e) => [e.id, entrySignature(e)]));
  const puts = cleanList.filter((e) => st.sigs.get(e.id) !== next.get(e.id));
  const dels = [...st.sigs.keys()].filter((id) => !next.has(id));
  st.sigs = next;
  st.queue = st.queue
    .then(() => Promise.all([idbApplyDiff(st.db, puts, dels), assetMemoryManager.flushIdb()]))
    .then(() => { st.lastError = ''; })
    .catch((err) => { st.lastError = err?.message || String(err); });
  return st.queue;
}

/** Resolves when every queued IndexedDB metadata & blob write has finished. */
export function flushGlbLibrary() {
  return Promise.all([
    _idbState ? _idbState.queue : Promise.resolve(),
    assetMemoryManager.flushIdb()
  ]);
}

export function loadGlbLibrary(storageOverride) {
  if (storageOverride === undefined && _idbState) {
    return _idbState.cache.slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  const storage = getStorage(storageOverride);
  if (!storage) return [];
  if (_memoryLibrary.has(storage)) {
    return _memoryLibrary.get(storage).slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  try {
    const raw = storage.getItem(GLB_LIBRARY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(sanitizeLibraryEntry)
      .filter(Boolean)
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  } catch {
    return [];
  }
}

export function saveGlbLibrary(entries, storageOverride) {
  const normalized = (Array.isArray(entries) ? entries : [])
    .map(sanitizeLibraryEntry)
    .filter(Boolean);
  if (storageOverride === undefined && _idbState) {
    idbPersist(normalized);
    return { ok: true, entries: normalized };
  }
  const storage = getStorage(storageOverride);
  if (!storage) return { ok: true, entries: normalized };
  // Store lightweight metadata + hash in localStorage; raw binary stays in AssetMemoryManager / IDB
  const metadataOnly = normalized.map((e) => toIndexRecord(e));
  try {
    storage.setItem(GLB_LIBRARY_STORAGE_KEY, JSON.stringify(metadataOnly));
    _memoryLibrary.delete(storage);
    return { ok: true, entries: normalized };
  } catch (err) {
    _memoryLibrary.set(storage, normalized);
    return { ok: false, error: err?.message || 'Storage quota exceeded', entries: normalized };
  }
}

const HIDDEN_CATEGORIES_KEY = 'kings_lands_glb_hidden_categories_v1';

function loadHiddenCategories(storageOverride) {
  try {
    const raw = getStorage(storageOverride)?.getItem(HIDDEN_CATEGORIES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.map((c) => String(c).toLowerCase()) : []);
  } catch (_) { return new Set(); }
}

/**
 * Deletes a category: its objects move to "General" (nothing is lost, no re-import needed); a built-in category name is hidden.
 * "General" itself cannot be deleted.
 */
export function deleteGlbCategory(name, storageOverride) {
  const cat = normalizeGlbCategory(name);
  if (cat.toLowerCase() === 'general') return { ok: false, error: 'General cannot be deleted', entries: loadGlbLibrary(storageOverride) };
  const moved = loadGlbLibrary(storageOverride).map((e) =>
    normalizeGlbCategory(e.category).toLowerCase() === cat.toLowerCase() ? { ...e, category: 'General' } : e);
  try {
    const hidden = loadHiddenCategories(storageOverride);
    hidden.add(cat.toLowerCase());
    getStorage(storageOverride)?.setItem(HIDDEN_CATEGORIES_KEY, JSON.stringify([...hidden]));
  } catch (_) { /* hiding is cosmetic */ }
  return saveGlbLibrary(moved, storageOverride);
}

export function getGlbLibraryCategories(entries = []) {
  const hiddenCats = loadHiddenCategories();
  const used = new Set((entries || []).map((e) => normalizeGlbCategory(e?.category).toLowerCase()));
  const out = DEFAULT_GLB_CATEGORIES.filter((c) => !hiddenCats.has(c.toLowerCase()) || used.has(c.toLowerCase()) || c === 'General');
  const seen = new Set(out.map((c) => c.toLowerCase()));
  for (const item of entries || []) {
    const cat = normalizeGlbCategory(item?.category);
    if (!seen.has(cat.toLowerCase())) {
      seen.add(cat.toLowerCase());
      out.push(cat);
    }
  }
  return out;
}

export function upsertGlbLibraryEntry(rawEntry, storageOverride) {
  const clean = sanitizeLibraryEntry(rawEntry);
  if (!clean) return { ok: false, error: 'Invalid GLB library entry', entries: loadGlbLibrary(storageOverride) };
  const current = loadGlbLibrary(storageOverride);
  const existingIdx = current.findIndex(
    (e) => e.id === clean.id || (clean.hash && e.hash === clean.hash)
  );
  let savedEntry = clean;
  if (existingIdx >= 0) {
    const prev = current[existingIdx];
    savedEntry = attachLazyBase64Getter({
      ...prev,
      ...clean,
      id: prev.id,
      hash: clean.hash || prev.hash || '',
      thumbnailDataUrl: clean.thumbnailDataUrl || prev.thumbnailDataUrl || '',
      addedAt: Date.now()
    });
    current.splice(existingIdx, 1);
  }
  const next = [savedEntry, ...current];
  const res = saveGlbLibrary(next, storageOverride);
  return { ...res, entry: savedEntry };
}

/** Stores a generated thumbnail on an existing entry in place (order unchanged) so every tool's palette shows a picture, not a placeholder. */
export function setGlbLibraryThumbnail(id, thumbnailDataUrl, storageOverride) {
  if (!id || typeof thumbnailDataUrl !== 'string' || !thumbnailDataUrl) return false;
  const current = loadGlbLibrary(storageOverride);
  const e = current.find((x) => x.id === id);
  if (!e || e.thumbnailDataUrl) return false;
  e.thumbnailDataUrl = thumbnailDataUrl;
  return saveGlbLibrary(current, storageOverride).ok;
}

export function deleteGlbLibraryEntry(id, storageOverride) {
  if (!id) return { ok: false, entries: loadGlbLibrary(storageOverride) };
  const current = loadGlbLibrary(storageOverride);
  const removed = current.find((e) => e.id === id);
  const next = current.filter((e) => e.id !== id);
  if (removed?.hash && !next.some((e) => e.hash === removed.hash)) {
    assetMemoryManager.deleteBinary(removed.hash);
  }
  assetMemoryManager.invalidateAsset(id);
  return saveGlbLibrary(next, storageOverride);
}

/**
 * Discovers any GLB parts already saved inside buildings and ensures they are listed
 * in the reusable GLB library (never duplicates matching hash or id).
 */
export function syncLibraryFromBuildings(buildingsData, storageOverride) {
  const bMap = buildingsData?.buildings;
  if (!bMap || typeof bMap !== 'object') return loadGlbLibrary(storageOverride);
  const current = loadGlbLibrary(storageOverride);
  const knownHashes = new Set(current.map((e) => e.hash).filter(Boolean));
  const knownIds = new Set(current.map((e) => e.id));
  let changed = false;

  for (const bDef of Object.values(bMap)) {
    for (const p of bDef?.parts || []) {
      if (p?.kind !== 'model' || p.model?.type !== 'glb') continue;
      if (!p.model?.glbBase64 && !p.model?.hash && !p.model?.remoteUrl) continue;
      const baseId = String(p.model.ref || p.id || `glb_${knownIds.size + 1}`);
      let id = baseId;
      for (let i = 2; knownIds.has(id); i++) id = `${baseId}_${i}`;
      const entry = sanitizeLibraryEntry({
        id,
        name: p.model.name || p.name || id,
        category: p.model.category || 'General',
        hash: p.model.hash || p.model.assetHash,
        glbBase64: p.model.glbBase64,
        glbByteLength: p.model.glbByteLength,
        remoteUrl: p.model.remoteUrl,
        fitSize: p.model.fitSize || 4,
        originalTriangles: p.model.originalTriangles || 0,
        triangles: p.model.triangles || 0,
        detail: p.model.detail || 'original',
        addedAt: Date.now()
      });
      if (!entry) continue;
      if (entry.hash && knownHashes.has(entry.hash)) continue;
      current.push(entry);
      if (entry.hash) knownHashes.add(entry.hash);
      knownIds.add(entry.id);
      changed = true;
    }
  }
  if (changed) {
    const res = saveGlbLibrary(current, storageOverride);
    return res.entries;
  }
  return current;
}

/**
 * Objects imported in the map editor (`customPropAssets` of saved maps) become library entries too, so both tools
 * share one object library. Same dedupe rule: never a second entry for the same id or hash.
 */
export function syncLibraryFromMaps(savedMaps, storageOverride) {
  const current = loadGlbLibrary(storageOverride);
  const knownHashes = new Set(current.map((e) => e.hash).filter(Boolean));
  const knownIds = new Set(current.map((e) => e.id));
  let changed = false;
  for (const m of Array.isArray(savedMaps) ? savedMaps : []) {
    for (const a of m?.customPropAssets || []) {
      if (a?.kind !== 'glb_textured') continue;
      if (!a.glbBase64 && !a.hash && !a.remoteUrl) continue;
      if (knownIds.has(a.id)) continue;
      const entry = sanitizeLibraryEntry({
        id: a.id,
        name: a.name,
        category: a.category || 'General',
        hash: a.hash || a.assetHash,
        glbBase64: a.glbBase64,
        glbByteLength: a.glbByteLength,
        remoteUrl: a.remoteUrl,
        fitSize: a.fitSize || 6,
        thumbnailDataUrl: a.thumbnailDataUrl || '',
        detail: 'original',
        addedAt: Date.now()
      });
      if (!entry) continue;
      if (entry.hash && knownHashes.has(entry.hash)) continue;
      current.push(entry);
      if (entry.hash) knownHashes.add(entry.hash);
      knownIds.add(entry.id);
      changed = true;
    }
  }
  return changed ? saveGlbLibrary(current, storageOverride).entries : current;
}

/**
 * Syncs a Cloud Index manifest (array, `{ assets }`, or URL) into metadata storage WITHOUT downloading GLB payloads upfront.
 */
export async function syncGlbCloudIndex(manifestOrUrl, { storageOverride, fetchFn = null } = {}) {
  const { items } = await assetMemoryManager.syncCloudIndex(manifestOrUrl, { fetchFn });
  const current = loadGlbLibrary(storageOverride);
  const byId = new Map(current.map((e) => [e.id, e]));
  let changed = false;
  for (const meta of items) {
    const clean = sanitizeLibraryEntry(meta);
    if (!clean) continue;
    const prev = byId.get(clean.id);
    if (!prev || entrySignature(toIndexRecord(prev)) !== entrySignature(toIndexRecord(clean))) {
      byId.set(clean.id, attachLazyBase64Getter({ ...(prev || {}), ...clean }));
      changed = true;
    }
  }
  const merged = [...byId.values()];
  return changed ? saveGlbLibrary(merged, storageOverride) : { ok: true, entries: merged };
}

/** Exports metadata-only cloud index JSON for all library assets (zero binary blobs included). */
export function exportGlbAssetIndex(storageOverride) {
  return assetMemoryManager.exportAssetIndex(loadGlbLibrary(storageOverride));
}

export async function resolveGlbEntryBuffer(entryOrRef, options = {}) {
  return assetMemoryManager.resolveModelBuffer(entryOrRef, options);
}

export function countGlbSceneTriangles(scene) {
  let tris = 0;
  for (const p of scene?.primitives || []) {
    tris += Math.floor((p?.indices?.length || 0) / 3);
  }
  return tris;
}

/**
 * Converts a simplified static mesh (vertices/faces/colors/normals) into a binary `.glb` ArrayBuffer
 * via Three.js `GLTFExporter`.
 */
export async function exportStaticMeshToGlbBuffer(mesh) {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const { vertices = [], faces = [], colors = [], normals = null } = mesh || {};
  const nV = vertices.length;
  const positions = new Float32Array(nV * 3);
  const colArr = new Float32Array(nV * 3);
  const tmp = new THREE.Color();

  for (let i = 0; i < nV; i++) {
    const v = vertices[i] || [0, 0, 0];
    positions[i * 3] = Number(v[0]) || 0;
    positions[i * 3 + 1] = Number(v[1]) || 0;
    positions[i * 3 + 2] = Number(v[2]) || 0;

    const c = colors[i] || [200, 200, 200];
    tmp.setRGB((c[0] ?? 200) / 255, (c[1] ?? 200) / 255, (c[2] ?? 200) / 255, THREE.SRGBColorSpace);
    colArr[i * 3] = tmp.r;
    colArr[i * 3 + 1] = tmp.g;
    colArr[i * 3 + 2] = tmp.b;
  }

  const indices = nV > 65535
    ? new Uint32Array(faces.length * 3)
    : new Uint16Array(faces.length * 3);
  for (let f = 0; f < faces.length; f++) {
    const tri = faces[f] || [0, 0, 0];
    indices[f * 3] = tri[0];
    indices[f * 3 + 1] = tri[1];
    indices[f * 3 + 2] = tri[2];
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  if (Array.isArray(normals) && normals.length === nV) {
    const normArr = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) {
      const n = normals[i] || [0, 1, 0];
      normArr[i * 3] = n[0];
      normArr[i * 3 + 1] = n[1];
      normArr[i * 3 + 2] = n[2];
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  } else {
    geo.computeVertexNormals();
  }
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.85,
    metalness: 0.05
  });
  const threeMesh = new THREE.Mesh(geo, mat);
  threeMesh.name = 'imported_building_part';

  const exporter = new GLTFExporter();
  const out = await exporter.parseAsync(threeMesh, { binary: true });
  geo.dispose();
  mat.dispose();

  if (out instanceof ArrayBuffer) return out;
  if (ArrayBuffer.isView(out)) return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
  throw new Error('GLTFExporter did not return binary GLB output');
}

/**
 * Reads a `.glb` File, caps overly dense imports at 16,000 triangles (preserving full original
 * PBR textures when already within budget), registers the binary locally in AssetMemoryManager,
 * and returns ready-to-store metadata + local cache reference.
 */
export async function prepareGlbAssetForImport(file, {
  name = '',
  category = 'General',
  fitSize = 4
} = {}) {
  if (!file) throw new Error('No .glb file provided');
  const buf = await file.arrayBuffer();
  const [{ readGlb }, { buildStaticMeshFromScene }] = await Promise.all([
    import('../import/glbReader.js'),
    import('../import/glbToUnit.js')
  ]);

  const scene = await readGlb(buf);
  const originalTriangles = countGlbSceneTriangles(scene);
  const maxImportBudget = BUILDING_DETAIL_BUDGETS.high;
  const effFitSize = Math.max(0.1, Number(fitSize) || 4);
  const cleanName = String(name || file.name || 'Model').replace(/\.[^.]+$/, '').trim() || 'Model';
  const cleanCategory = normalizeGlbCategory(category);

  let finalBuf = buf;
  let finalTriangles = originalTriangles;
  let decimated = false;

  if (originalTriangles > maxImportBudget) {
    const mesh = buildStaticMeshFromScene(scene, {
      rotateYDeg: 0,
      budget: maxImportBudget,
      smoothNormals: true,
      fit: { mode: 'size', size: effFitSize, anchor: 'base', offset: [0, 0, 0] }
    });
    finalBuf = await exportStaticMeshToGlbBuffer(mesh);
    finalTriangles = mesh.info.triangles;
    decimated = true;
  }

  const id = `glb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const reg = assetMemoryManager.registerBinary(finalBuf, {
    id,
    name: cleanName,
    category: cleanCategory,
    fitSize: effFitSize,
    originalTriangles,
    triangles: finalTriangles,
    detail: 'original'
  });

  return attachLazyBase64Getter({
    id,
    name: cleanName,
    category: cleanCategory,
    hash: reg?.hash || '',
    glbByteLength: finalBuf.byteLength,
    fitSize: effFitSize,
    originalTriangles,
    triangles: finalTriangles,
    detail: 'original',
    decimated
  });
}

