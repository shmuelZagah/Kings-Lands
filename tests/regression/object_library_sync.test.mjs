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
