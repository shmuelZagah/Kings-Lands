import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AssetMemoryManager,
  assetMemoryManager,
  arrayBufferToBase64,
  computeBufferHash,
  stripAssetToMetadata
} from '../../src/data/assetMemoryManager.js';
import {
  setActiveCustomMapState,
  saveMapToLibrary,
  CUSTOM_MAP_STORAGE_KEY,
  SAVED_MAPS_LIST_STORAGE_KEY,
  hydrateMapState
} from '../../src/tools/map_editor/mapStateManager.js';
import { dataRegistry, CRASH_BACKUP_STORAGE_KEY } from '../../src/data/dataRegistry.js';
import { newPart } from '../../src/data/buildingParts.js';
import { modelProvider } from '../../src/render/modelProvider.js';
import { ModelFactory } from '../../src/render/modelFactory.js';
import { BuildingModelFactory } from '../../src/render/buildingModelFactory.js';
import {
  initGlbLibrary,
  loadGlbLibrary,
  upsertGlbLibraryEntry,
  syncGlbCloudIndex,
  exportGlbAssetIndex,
  flushGlbLibrary
} from '../../src/tools/studio/buildingGlbLibrary.js';
import { prepareGlbRenderBuffer } from '../../src/tools/studio/buildingGlbRender.js';

function makeMockStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; }
  };
}

function makeFakeIndexedDB() {
  const stores = new Map([['entries', new Map()], ['blobs', new Map()]]);
  const makeReq = (fn) => {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
    queueMicrotask(() => {
      try {
        req.result = fn();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (n) => {
      if (!stores.has(n)) stores.set(n, new Map());
      return {};
    },
    transaction: (storeName) => {
      const storeMap = stores.get(storeName);
      const tx = { oncomplete: null, onerror: null, onabort: null };
      const finish = () => queueMicrotask(() => tx.oncomplete?.());
      return Object.assign(tx, {
        objectStore: () => ({
          getAll: () => makeReq(() => [...storeMap.values()]),
          get: (k) => makeReq(() => storeMap.get(k)),
          put: (v) => {
            const key = storeName === 'blobs' ? v.hash : v.id;
            storeMap.set(key, v);
            finish();
            return {};
          },
          delete: (k) => {
            storeMap.delete(k);
            finish();
            return {};
          }
        })
      });
    }
  };
  const indexedDB = {
    open: () => {
      const req = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    }
  };
  return { indexedDB, stores };
}

test('AssetMemoryManager: hash deduplication, local IndexedDB blob caching, and cloud index lazy fetch', async () => {
  const mgr = new AssetMemoryManager();
  const { indexedDB, stores } = makeFakeIndexedDB();
  const openDb = await new Promise((resolve) => {
    const r = indexedDB.open('test', 2);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('entries', { keyPath: 'id' });
      r.result.createObjectStore('blobs', { keyPath: 'hash' });
    };
    r.onsuccess = () => resolve(r.result);
  });
  await mgr.bindIdb(openDb);

  const bytesA = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4]).buffer;
  const bytesB = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4]).buffer; // identical binary

  const r1 = mgr.registerBinary(bytesA, { id: 'obj_1', name: 'Castle Gate', category: 'Walls' });
  const r2 = mgr.registerBinary(bytesB, { id: 'obj_2', name: 'Castle Gate Copy', category: 'Walls' });
  assert.equal(r1.hash, r2.hash, 'Identical binary payloads deduplicate to same content hash');
  assert.equal(mgr.getMemoryStats().binaryCount, 1, 'Binary stored only once in RAM cache');
  await mgr.flushIdb();
  assert.equal(stores.get('blobs').size, 1, 'Binary stored only once in IndexedDB blobs store');

  // Cloud index sync: metadata only (no eager download)
  let fetchCount = 0;
  const remoteBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 9, 8, 7, 6]).buffer;
  const remoteHash = computeBufferHash(remoteBytes);
  const mockFetch = async () => {
    fetchCount++;
    return { ok: true, arrayBuffer: async () => remoteBytes };
  };

  await mgr.syncCloudIndex({
    version: 1,
    assets: [
      {
        id: 'cloud_tower',
        name: 'Cloud Watchtower',
        category: 'Props',
        hash: remoteHash,
        glbByteLength: remoteBytes.byteLength,
        remoteUrl: 'https://cdn.example.invalid/assets/cloud_tower.glb'
      }
    ]
  });
  assert.equal(fetchCount, 0, 'Cloud index sync never downloads GLB binaries upfront');

  // First resolve fetches remoteUrl ONCE and caches into RAM + IDB
  const resolved1 = await mgr.resolveModelBuffer({ id: 'cloud_tower' }, { fetchFn: mockFetch });
  assert.equal(fetchCount, 1);
  assert.equal(resolved1.byteLength, remoteBytes.byteLength);

  // Second resolve reads from local cache (zero extra network requests)
  const resolved2 = await mgr.resolveModelBuffer({ id: 'cloud_tower' }, { fetchFn: mockFetch });
  assert.equal(fetchCount, 1);
  assert.equal(resolved2.byteLength, remoteBytes.byteLength);

  // Exported cloud index never leaks binary glbBase64 or glbBuffer
  const indexJson = JSON.stringify(mgr.exportAssetIndex());
  assert.equal(indexJson.includes('glbBase64'), false);
  assert.equal(indexJson.includes('glbBuffer'), false);
  assert.ok(indexJson.includes('cloud_tower'));
});

test('IndexedDB v2 migration splits v1 glbBase64 entries into metadata entries and binary blobs', async () => {
  const { indexedDB, stores } = makeFakeIndexedDB();
  const sampleBuf = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 11, 22, 33, 44]).buffer;
  const sampleB64 = arrayBufferToBase64(sampleBuf);
  stores.get('entries').set('legacy_1', {
    id: 'legacy_1',
    name: 'Legacy Prop',
    category: 'Props',
    glbBase64: sampleB64,
    fitSize: 4
  });

  const ok = await initGlbLibrary({ force: true, indexedDB, storage: makeMockStorage() });
  assert.equal(ok, true);
  await flushGlbLibrary();

  const storedEntry = stores.get('entries').get('legacy_1');
  assert.equal(storedEntry.glbBase64, undefined, 'Migrated metadata entry omits glbBase64');
  assert.ok(storedEntry.hash, 'Migrated metadata entry records content hash');
  assert.equal(stores.get('blobs').has(storedEntry.hash), true, 'Binary moved into IDB blobs store');

  // Re-exporting index contains metadata without inline base64, while buffer still resolves locally
  const idx = exportGlbAssetIndex();
  assert.equal(JSON.stringify(idx).includes(sampleB64), false);
  const resolved = await prepareGlbRenderBuffer({ ref: 'legacy_1', hash: storedEntry.hash, detail: 'original' });
  assert.equal(resolved?.byteLength, sampleBuf.byteLength);

  // Syncing cloud manifest through library helper stores metadata + hash
  await syncGlbCloudIndex([{ id: 'remote_x', name: 'Remote X', hash: 'glb_8_deadbeef00000001', remoteUrl: 'https://cdn.example.invalid/x.glb' }]);
  assert.ok(loadGlbLibrary().some((e) => e.id === 'remote_x'));

  // Upsert local base64 into library strips binary from JSON serialization while preserving local resolution
  upsertGlbLibraryEntry({ id: 'local_y', name: 'Local Y', glbBase64: sampleB64 }, makeMockStorage());
  const stripped = stripAssetToMetadata({ id: 'local_y', hash: storedEntry.hash, glbBase64: sampleB64 });
  assert.equal(stripped.glbBase64, undefined);
});

test('localStorage persistence strips inline glbBase64 blobs in Map Editor and DataRegistry crash backups', async () => {
  const storage = makeMockStorage();
  const prevLs = globalThis.localStorage;
  globalThis.localStorage = storage;

  try {
    const sampleBuf = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 5, 6, 7, 8]).buffer;
    const sampleB64 = arrayBufferToBase64(sampleBuf);

    // 1. Map state saved to localStorage omits huge inline glbBase64
    const mapState = hydrateMapState({
      isCustomMapActive: true,
      name: 'Local Cache Map',
      customPropAssets: [
        {
          id: 'map_prop_1',
          name: 'Cached Prop',
          kind: 'glb_textured',
          glbBase64: sampleB64,
          glbByteLength: sampleBuf.byteLength,
          fitSize: 5
        }
      ]
    });
    setActiveCustomMapState(mapState);
    saveMapToLibrary(mapState);

    const rawActive = storage.getItem(CUSTOM_MAP_STORAGE_KEY) || '';
    const rawSaved = storage.getItem(SAVED_MAPS_LIST_STORAGE_KEY) || '';
    assert.equal(rawActive.includes(sampleB64), false, 'Active map in localStorage omits binary base64');
    assert.equal(rawSaved.includes(sampleB64), false, 'Saved maps list in localStorage omits binary base64');
    const parsedActive = JSON.parse(rawActive);
    assert.ok(parsedActive.customPropAssets[0].hash, 'Map localStorage keeps hash reference');
    assert.equal(assetMemoryManager.hasBinary(parsedActive.customPropAssets[0].hash), true, 'Binary remains cached locally in AssetMemoryManager');

    // 2. DataRegistry building GLB crash backup in localStorage omits inline glbBase64 while validating cleanly
    dataRegistry.resetToDefaults();
    dataRegistry.setDevEndpointConfig({
      enabled: true,
      fetchImpl: async () => { throw new Error('endpoint down'); }
    });
    const barracks = dataRegistry.getBuilding('barracks');
    barracks.parts = [
      newPart('model', {
        id: 'glb_roof',
        model: { type: 'glb', ref: 'roof_ref_1', glbBase64: sampleB64, fitSize: 4 }
      })
    ];
    const saveRes = dataRegistry.saveBuilding('barracks', barracks);
    assert.equal(saveRes.ok, true);
    await dataRegistry.flushPersist();
    const rawBackup = storage.getItem(CRASH_BACKUP_STORAGE_KEY) || '';
    assert.equal(rawBackup.includes(sampleB64), false, 'DataRegistry localStorage crash backup omits inline GLB base64');
    assert.ok(rawBackup.includes(computeBufferHash(sampleBuf)), 'DataRegistry crash backup stores hash metadata reference');
  } finally {
    dataRegistry.setDevEndpointConfig({ enabled: null, fetchImpl: null });
    dataRegistry.resetToDefaults();
    globalThis.localStorage = prevLs;
  }
});

test('Single Source of Truth: ModelFactory, BuildingModelFactory, MapStateManager & ModelProvider share one AssetMemoryManager', () => {
  const mfA = new ModelFactory({});
  const mfB = new ModelFactory({});
  const bf = new BuildingModelFactory();

  assert.equal(modelProvider.getAssetMemoryManager(), assetMemoryManager);
  assert.equal(mfA.adapter._geometryCache, assetMemoryManager.geometries);
  assert.equal(mfB.adapter._geometryCache, assetMemoryManager.geometries);
  assert.equal(mfA.adapter._materialCache, assetMemoryManager.materials);
  assert.equal(bf._sharedMaterials, assetMemoryManager.materials);
  assert.equal(bf._skinGeoCache, assetMemoryManager.geometries);
});
