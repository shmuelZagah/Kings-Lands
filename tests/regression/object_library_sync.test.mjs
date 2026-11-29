import test from 'node:test';
import assert from 'node:assert/strict';
import { loadGlbLibrary, upsertGlbLibraryEntry, syncLibraryFromMaps, deleteGlbCategory } from '../../src/tools/studio/buildingGlbLibrary.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };

test('objects imported in the map editor appear once in the shared library, with category and thumbnail', () => {
  const st = mem();
  const maps = [{ customPropAssets: [
    { id: 'custom_prop_glb_1', name: 'Statue', kind: 'glb_textured', glbBase64: 'AAAA', category: 'Props', thumbnailDataUrl: 'data:x' },
    { id: 'custom_prop_json_2', name: 'Json', kind: 'json', parts: [] }
  ] }, { customPropAssets: [{ id: 'custom_prop_glb_1', name: 'Statue', kind: 'glb_textured', glbBase64: 'AAAA' }] }];
  syncLibraryFromMaps(maps, st);
  syncLibraryFromMaps(maps, st);
  const lib = loadGlbLibrary(st);
  assert.equal(lib.length, 1, 'only glb objects, no duplicates, idempotent');
  assert.deepEqual([lib[0].id, lib[0].category, lib[0].thumbnailDataUrl, lib[0].detail], ['custom_prop_glb_1', 'Props', 'data:x', 'original']);
});

test('the same glb imported in the lab and in the map editor is one library entry', () => {
  const st = mem();
  upsertGlbLibraryEntry({ id: 'lab_1', name: 'Roof', glbBase64: 'BBBB', category: 'Roofs' }, st);
  syncLibraryFromMaps([{ customPropAssets: [{ id: 'map_1', name: 'Roof', kind: 'glb_textured', glbBase64: 'BBBB' }] }], st);
  assert.equal(loadGlbLibrary(st).length, 1);
});

test('deleting a category moves its objects to General (nothing lost); General cannot be deleted', () => {
  const st = mem();
  upsertGlbLibraryEntry({ id: 'a', name: 'A', glbBase64: 'CCCC', category: 'Towers' }, st);
  upsertGlbLibraryEntry({ id: 'b', name: 'B', glbBase64: 'DDDD', category: 'Roofs' }, st);
  assert.equal(deleteGlbCategory('Towers', st).ok, true);
  const lib = loadGlbLibrary(st);
  assert.equal(lib.length, 2);
  assert.equal(lib.find((e) => e.id === 'a').category, 'General');
  assert.equal(lib.find((e) => e.id === 'b').category, 'Roofs');
  assert.equal(deleteGlbCategory('General', st).ok, false);
});

test('a generated thumbnail is stored on the entry in place (order kept, never overwritten)', async () => {
  const { upsertGlbLibraryEntry, loadGlbLibrary, setGlbLibraryThumbnail } = await import('../../src/tools/studio/buildingGlbLibrary.js');
  const mem = new Map();
  const st = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  upsertGlbLibraryEntry({ id: 'a', name: 'A', glbBase64: 'QUFB' }, st);
  upsertGlbLibraryEntry({ id: 'b', name: 'B', glbBase64: 'QkJC' }, st);
  assert.equal(setGlbLibraryThumbnail('a', 'data:image/png;base64,xx', st), true);
  assert.deepEqual(loadGlbLibrary(st).map((e) => e.id), ['b', 'a']);
  assert.equal(loadGlbLibrary(st).find((e) => e.id === 'a').thumbnailDataUrl, 'data:image/png;base64,xx');
  assert.equal(setGlbLibraryThumbnail('a', 'data:other', st), false, 'existing thumbnail kept');
});

test('when the browser storage is full the library still lists the object for this session (and reports ok:false)', async () => {
  const { upsertGlbLibraryEntry, loadGlbLibrary } = await import('../../src/tools/studio/buildingGlbLibrary.js');
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem() {} };
  const res = upsertGlbLibraryEntry({ id: 'big', name: 'Big', category: 'Props', glbBase64: 'QUFB' }, full);
  assert.equal(res.ok, false);
  assert.deepEqual(loadGlbLibrary(full).map((e) => e.id), ['big']);
});

test('IndexedDB helper: change signature detects edits without comparing the big payload', async () => {
  const { entrySignature } = await import('../../src/tools/studio/glbLibraryIdb.js');
  const e = { id: 'a', name: 'A', category: 'Props', detail: 'original', fitSize: 4, addedAt: 1, thumbnailDataUrl: '', glbBase64: 'AAAA' };
  assert.equal(entrySignature(e), entrySignature({ ...e }));
  assert.notEqual(entrySignature(e), entrySignature({ ...e, category: 'Walls' }));
  assert.notEqual(entrySignature(e), entrySignature({ ...e, thumbnailDataUrl: 'data:x' }));
});
