/**
 * Animation Lab visual gear picker: gallery cards, View alone, Capture (must change the card picture AND persist),
 * lazy automatic pictures, and the Weapons tab icon.
 */
import { describe, it } from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';

import { dataRegistry } from '../../src/data/dataRegistry.js';
import { StudioStateManager } from '../../src/tools/studio/studioStateManager.js';
import { UnitsBuildingsStateManager } from '../../src/tools/units_buildings/unitsBuildingsStateManager.js';
import { renderWeaponsRightInspectorHtml } from '../../src/tools/units_buildings/weaponsTabRenderer.js';
import { studioImportMethods } from '../../src/tools/studio/studioImport.js';
import { studioGearGalleryMethods } from '../../src/tools/studio/studioGearGallery.js';
import { getGearThumbnail, readGearThumbnail, gearThumbnailSource } from '../../src/tools/studio/gearThumbnails.js';

if (!globalThis.localStorage) {
  const mem = {};
  globalThis.localStorage = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; }, key: (i) => Object.keys(mem)[i] ?? null, get length() { return Object.keys(mem).length; } };
}

const png = (tag) => `data:image/png;base64,${Buffer.from(tag).toString('base64')}`;

function makeCtx(ids) {
  const sm = new StudioStateManager();
  const host = {
    innerHTML: '', classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {},
    querySelector: () => null
  };
  const calls = { equip: [], alone: [] };
  let n = 0;
  const ctx = {
    ...studioGearGalleryMethods,
    stateManager: sm,
    get unitsData() { return sm.data; },
    currentFaction: 'human',
    rootContainer: { querySelector: (s) => (s === '#st-gear-gallery' ? host : null) },
    _gearItemsFor: () => ids,
    _slotOf: () => 'hand',
    _eq: () => ({ weapon_socket_R: { prefab: ids[0] } }),
    _friendlyPrefabLabel: (id, pf) => pf?.name || id,
    _toast() {},
    _equipSlot(j, id) { calls.equip.push([j, id]); },
    _enterViewAlone(id) { calls.alone.push(id); },
    _makeGearThumb: (id) => png(`auto:${id}:${++n}`),
    _scheduleGearThumbPump() {}
  };
  return { ctx, host, calls, sm };
}

describe('gear gallery', () => {
  it('lists a card per item with an eye, highlights the selected one and equips on click', () => {
    dataRegistry.resetToDefaults();
    const { ctx, calls } = makeCtx(['sword', 'ravan_prince_sword']);
    ctx._openGearGallery('weapon_socket_R');
    const html = ctx._gearGalleryHtml();
    assert.match(html, /data-gallery-card="sword"/);
    assert.match(html, /data-gallery-card="ravan_prince_sword"/);
    assert.equal((html.match(/data-gallery-eye=/g) || []).length, 2, 'one eye per card');
    assert.match(html, /border-emerald-400[^"]*"[^>]*title="[^"]*">\s*<div class="relative[^]*?data-gallery-eye="sword"/, 'sword (equipped) is highlighted');

    const target = (attr, val) => ({ closest: (sel) => (sel.includes(attr) ? { dataset: { [attr.replace(/\[data-|\]/g, '').replace(/-(\w)/g, (_, c) => c.toUpperCase())]: val } } : null) });
    ctx._onGearGalleryClick({ target: target('[data-gallery-card]', 'ravan_prince_sword'), stopPropagation() {} });
    assert.deepEqual(calls.equip, [['weapon_socket_R', 'ravan_prince_sword']]);
    ctx._onGearGalleryClick({ target: target('[data-gallery-eye]', 'sword'), stopPropagation() {} });
    assert.deepEqual(calls.alone, ['sword'], 'eye = view alone');
    assert.equal(calls.equip.length, 1, 'view alone does not change the equipment');
    dataRegistry.resetToDefaults();
  });

  it('automatic pictures are made a few per tick, never overwrite a captured one, and are saved', () => {
    dataRegistry.resetToDefaults();
    const ids = ['sword', 'shield', 'spear', 'crossbow', 'bow'];
    const { ctx } = makeCtx(ids);
    ctx._queueGearThumbs(ids);
    assert.equal(ctx._pumpGearThumbs(3), 3, 'at most 3 per tick');
    assert.equal(getGearThumbnail('bow'), '', 'not yet made (lazy)');
    assert.equal(ctx._pumpGearThumbs(3), 2);
    for (const id of ids) {
      assert.ok(getGearThumbnail(id).startsWith('data:image/png'), `${id} picture persisted in dataRegistry`);
      assert.equal(gearThumbnailSource(dataRegistry.getCombinedVisuals().prefabs, id), 'auto');
    }
    const before = getGearThumbnail('sword');
    ctx._queueGearThumbs(['sword']);
    assert.equal(ctx._pumpGearThumbs(3), 0, 'already has a picture -> nothing regenerated');
    assert.equal(getGearThumbnail('sword'), before);
    dataRegistry.resetToDefaults();
  });

  it('Capture changes the card picture AND persists it through dataRegistry (shared gear and hero items)', () => {
    dataRegistry.resetToDefaults();
    const { ctx, host, sm } = makeCtx(['sword', 'wizard_staff']);
    // the Animation Lab shows hero items in its merged view
    sm.data.prefabs.wizard_staff = structuredClone(dataRegistry.getHeroesData().prefabs.wizard_staff);
    // the eye was clicked: the item is shown alone
    ctx._viewAlone = { id: 'sword' };
    ctx._setViewAloneUi = () => {};
    let shot = 0;
    ctx._gearCaptureDataUrl = () => png(`shot${++shot}`);
    ctx._openGearGallery('weapon_socket_R');

    const first = ctx._captureGearAlone();
    assert.equal(first.ok, true);
    assert.equal(getGearThumbnail('sword'), png('shot1'), 'saved in dataRegistry');
    assert.equal(gearThumbnailSource(dataRegistry.getCombinedVisuals().prefabs, 'sword'), 'captured');
    assert.ok(ctx._gearGalleryHtml().includes(png('shot1')), 'card shows the captured picture');

    ctx._captureGearAlone();   // Re-capture
    assert.equal(getGearThumbnail('sword'), png('shot2'));
    assert.ok(!ctx._gearGalleryHtml().includes(png('shot1')), 'old picture is gone from the card');

    // a captured picture is not replaced by the automatic one
    ctx._queueGearThumbs(['sword']);
    ctx._pumpGearThumbs(3);
    assert.equal(getGearThumbnail('sword'), png('shot2'));

    // hero-only item goes through the heroes domain
    sm.data.prefabs.wizard_staff = structuredClone(dataRegistry.getHeroesData().prefabs.wizard_staff);   // the lab's merged view
    ctx._viewAlone = { id: 'wizard_staff' };
    ctx._captureGearAlone();
    assert.equal(dataRegistry.getHeroesData().prefabs.wizard_staff.thumbnailUrl, png('shot3'));
    assert.equal(getGearThumbnail('wizard_staff'), png('shot3'));

    // a failed capture changes nothing
    ctx._gearCaptureDataUrl = () => '';
    const bad = ctx._captureGearAlone();
    assert.equal(bad.ok, false);
    assert.equal(getGearThumbnail('wizard_staff'), png('shot3'));

    // Weapons tab uses the same picture as the weapon icon
    const wsm = new UnitsBuildingsStateManager();
    const html = renderWeaponsRightInspectorHtml(wsm, 'melee_one_hand');
    assert.ok(html.includes(png('shot2')), 'Weapons tab icon = captured picture');
    assert.match(html, /data-wt-skin-icon="sword"/);

    // Reset to auto
    ctx._viewAlone = { id: 'sword' };
    ctx._resetGearPicture();
    assert.equal(gearThumbnailSource(dataRegistry.getCombinedVisuals().prefabs, 'sword'), 'auto');
    assert.notEqual(getGearThumbnail('sword'), png('shot2'));
    assert.equal(readGearThumbnail({ x: { thumbnailUrl: 'javascript:1' } }, 'x'), '', 'only image data urls accepted');
    void host;
    dataRegistry.resetToDefaults();
  });

  it('second click on the same eye leaves View alone; Move is blocked, Rotate allowed; turning is not a pose edit', async () => {
    dataRegistry.resetToDefaults();
    const { studioControlsAndLoopMethods } = await import('../../src/tools/studio/studioControlsAndLoop.js');
    const { studioGearAndPoseMethods } = await import('../../src/tools/studio/studioGearAndPose.js');
    const { ctx } = makeCtx(['sword', 'shield']);
    let left = 0, entered = [];
    ctx._exitViewAlone = () => { left++; ctx._viewAlone = null; return true; };
    ctx._enterViewAlone = (id) => { entered.push(id); ctx._viewAlone = { id }; return true; };
    ctx._openGearGallery('weapon_socket_R');
    const eye = (id) => ({ target: { closest: (sel) => (sel.includes('data-gallery-eye') ? { dataset: { galleryEye: id } } : null) }, stopPropagation() {} });
    ctx._onGearGalleryClick(eye('sword'));
    ctx._onGearGalleryClick(eye('sword'));
    assert.deepEqual(entered, ['sword']);
    assert.equal(left, 1, 'same eye again = back to the unit');

    const modes = [];
    const alone = {
      _viewAlone: { id: 'sword' }, editMode: 'pose', _toast() {},
      gizmoController: { setGizmoMode: (m) => modes.push(m) }
    };
    studioControlsAndLoopMethods._setGizmoModeChecked.call(alone, 'translate');
    studioControlsAndLoopMethods._setGizmoModeChecked.call(alone, 'rotate');
    assert.deepEqual(modes, ['rotate'], 'Move is ignored, Rotate works while viewing alone');

    let began = 0;
    studioGearAndPoseMethods._prepareEdit.call({ _viewAlone: { id: 'sword' }, _beginEdit() { began++; } });
    assert.equal(began, 0, 'rotating the item does not start a pose edit');
    studioGearAndPoseMethods._onPoseEdited.call({ _viewAlone: { id: 'sword' }, get gizmoController() { throw new Error('must not touch the pose'); } });
  });

  it('layout: gallery sits left of the right inspector; there is no Back to unit button', () => {
    const app = fs.readFileSync(new URL('../../src/tools/studio/studioApp.js', import.meta.url), 'utf8');
    assert.match(app, /id="st-gear-gallery" class="[^"]*right-\[308px\]/);
    assert.ok(!app.includes('st-gear-alone-back'));
  });

  it('a captured picture survives later saves from the other labs and persists to the dev endpoint', async () => {
    dataRegistry.resetToDefaults();
    const posted = [];
    dataRegistry.setDevEndpointConfig({
      enabled: true,
      fetchImpl: async (_url, opts) => {
        if (opts?.method === 'POST') posted.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });
    try {
      const { ctx, sm } = makeCtx(['sword']);
      const other = new StudioStateManager();            // another lab's copy of the data (stale)
      const ub = new UnitsBuildingsStateManager();
      ctx.unitStateManager = other;
      ctx._viewAlone = { id: 'sword' };
      ctx._setViewAloneUi = () => {};
      ctx._gearCaptureDataUrl = () => png('keepme');
      assert.equal(ctx._captureGearAlone().ok, true);

      ub.unitsVisualsData = other.data;
      ub.saveAll();
      other.saveDraft();
      sm.saveDraft();
      await dataRegistry.flushPersist();

      assert.equal(getGearThumbnail('sword'), png('keepme'), 'other labs saving does not bring the old picture back');
      assert.equal(other.data.prefabs.sword.thumbnailUrl, png('keepme'), 'the other lab copy was updated too');
      assert.equal(
        posted.at(-1)?.sections?.unitsVisuals?.prefabs?.sword?.thumbnailUrl,
        png('keepme'),
        'captured thumbnail is written to the dev data endpoint'
      );
    } finally {
      dataRegistry.setDevEndpointConfig({ enabled: null, fetchImpl: null });
      dataRegistry.resetToDefaults();
    }
  });
});

describe('slot skins use the same gallery panel', () => {
  function skinCtx() {
    const { ctx, host } = makeCtx([]);
    const bDefs = { citadel: { name: 'Citadel', slots: { shape: 'circle', count: 2, radiusMeters: 8, allowed: [{ buildingId: 'watchtower' }] } }, watchtower: { name: 'Watchtower' } };
    ctx.ubStateManager = { buildingsData: { buildings: bDefs }, saveAll() { ctx.saved = (ctx.saved || 0) + 1; return { ok: true }; } };
    ctx.currentUnitId = 'citadel';
    ctx._renderGearPanel = () => ctx._renderGearGallery();
    ctx._impState = () => (ctx._imp = ctx._imp || {});
    ctx._renderImportPanel = () => { ctx.importRendered = true; };
    ctx.inspectorPanel = { switchTab: (t) => { ctx.tab = t; } };
    return { ctx, host, bDefs };
  }

  it('pad skin: cards with the current one highlighted, pick saves slotSkinId, Import skin adds floor skins', () => {
    dataRegistry.resetToDefaults();
    const { ctx, bDefs } = skinCtx();
    ctx._openSkinGallery('pad');
    let html = ctx._gearGalleryHtml();
    assert.match(html, /data-gallery-card="stone_pad"/);
    assert.match(html, /data-gallery-import[^>]*>Import skin</, 'built-in pad skins can be extended with imported ones');
    assert.equal((html.match(/data-gallery-eye=/g) || []).length, 5, 'every skin card has an eye');
    ctx._galleryImport();
    assert.equal(ctx._imp.buildingId, 'slotpad:citadel', 'pad skins are stored as a generic skin list of the host');
    ctx._pickSkinFromGallery('stone_pad');
    assert.equal(bDefs.citadel.slots.slotSkinId, 'stone_pad');
    ctx._pickSkinFromGallery('default');
    assert.equal(bDefs.citadel.slots.slotSkinId, undefined);
    assert.equal(ctx.saved, 2);
  });

  it('add-on skin: Import skin at the top opens the import tab for that building; pick stores skinId', () => {
    dataRegistry.resetToDefaults();
    const { ctx, bDefs } = skinCtx();
    ctx._openSkinGallery('addon', 0);
    const html = ctx._gearGalleryHtml();
    assert.match(html, /data-gallery-import[^>]*>Import skin</);
    assert.match(html, /data-gallery-card=""[^]*Follow active skin/);
    ctx._galleryImport();
    assert.equal(ctx._imp.kind, 'building');
    assert.equal(ctx._imp.buildingId, 'watchtower');
    assert.equal(ctx.tab, 'import');
    ctx._pickSkinFromGallery('default');
    assert.equal(bDefs.citadel.slots.allowed[0].skinId, 'default');
    ctx._pickSkinFromGallery('');
    assert.equal(bDefs.citadel.slots.allowed[0].skinId, undefined);
  });

  it('weapon/armor panels get the same Import button at the top, aimed at what the character holds', () => {
    dataRegistry.resetToDefaults();
    const { ctx } = makeCtx(['sword']);
    ctx._openGearGallery('weapon_socket_R');
    assert.match(ctx._gearGalleryHtml(), /data-gallery-import[^>]*>Import</);
    ctx._impState = () => (ctx._imp = ctx._imp || {});
    ctx._renderImportPanel = () => {};
    ctx._galleryTitle = () => 'Weapon R';
    ctx._handWeaponType = (j) => (j === 'weapon_socket_R' ? 'melee_long_one_hand' : '');
    ctx._galleryImport();
    assert.equal(ctx._imp.kind, 'weapon');
    assert.deepEqual(ctx._imp.target, { joint: 'weapon_socket_R', label: 'Weapon R', weaponType: 'melee_long_one_hand' });
    ctx._slotOf = () => 'head';
    ctx._openGearGallery('head');
    ctx._galleryImport();
    assert.equal(ctx._imp.kind, 'gear');
    assert.equal(ctx._imp.slot, 'head');
    assert.equal(ctx._imp.target.joint, 'head');
  });

  it('captured skin pictures are stored with the skin (add-on item, built-in look, pad)', () => {
    dataRegistry.resetToDefaults();
    const { ctx } = skinCtx();
    const png2 = png('captured');
    for (const [which, aIdx, id] of [['addon', 0, 'default'], ['pad', 0, 'stone_pad']]) {
      const ref = ctx._skinThumbRef(which, aIdx, id);
      assert.equal(ref.get(), '');
      assert.equal(ref.set(png2), true);
      assert.equal(ctx._skinThumbRef(which, aIdx, id).get(), png2);
      ctx._skinThumbRef(which, aIdx, id).clear();
      assert.equal(ctx._skinThumbRef(which, aIdx, id).get(), '');
    }
    // one storage path: a picture-only record in the same skin list, removed again when cleared and never a skin
    const padEntry = () => dataRegistry.getBuildingSkin('slotpad:citadel');
    ctx._skinThumbRef('pad', 0, 'stone_pad').set(png2);
    assert.equal(padEntry().items.stone_pad.pictureOnly, true);
    assert.equal(padEntry().items.stone_pad.thumbnailUrl, png2);
    ctx._openSkinGallery('pad');
    assert.equal(ctx._slotSkinOptions('pad').items.filter((i) => i.custom).length, 0, 'picture-only records are not listed as custom skins');
    ctx._skinThumbRef('pad', 0, 'stone_pad').clear();
    assert.equal(padEntry()?.items?.stone_pad, undefined);
  });

  it('budget follows the file (capped), presets and custom still work', () => {
    const { ctx } = makeCtx([]);
    ctx._budgetFor = studioImportMethods._budgetFor;
    assert.equal(ctx._budgetFor({ kind: 'gear', detail: 'original', custom: '', inspect: { originalTris: 12345 } }), 12345);
    assert.equal(ctx._budgetFor({ kind: 'gear', detail: 'original', custom: '', inspect: { originalTris: 9e6 } }), 200000);
    assert.equal(ctx._budgetFor({ kind: 'gear', detail: 'original', custom: '', inspect: null }), 200000);
    assert.equal(ctx._budgetFor({ kind: 'gear', detail: 'original', custom: '3000' }), 3000, 'a typed custom value wins');
    assert.ok(ctx._budgetFor({ kind: 'gear', detail: 'low', custom: '' }) < 12345);
  });

  it('a skin imported from a slot panel is selected for that slot', () => {
    dataRegistry.resetToDefaults();
    const { ctx } = skinCtx();
    ctx._openSkinGallery('addon', 0);
    ctx._galleryImport();
    assert.deepEqual(ctx._imp.slotTarget, { hostId: 'citadel', which: 'addon', aIdx: 0 });
  });
});
