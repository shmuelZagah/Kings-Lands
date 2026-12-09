import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { dataRegistry } from '../../src/data/dataRegistry.js';
import {
  normalizeLinearStructureType,
  normalizeWalkableConfig,
  validateLinearStructures,
  projectPartialBuildingsIntoBuildingsMap
} from '../../src/data/linearStructureRules.js';
import { isPartialOnly, validateBuildingSlotsAndPartials } from '../../src/data/slotRules.js';
import { renderBuildingsLeftListHtml } from '../../src/tools/units_buildings/buildingsTabRenderer.js';
import { renderLinearStructuresRightInspectorHtml } from '../../src/tools/units_buildings/linearStructuresTabRenderer.js';
import { renderAddonsRightInspectorHtml } from '../../src/tools/units_buildings/addonsTabRenderer.js';

const PARTIAL_SEGMENTS = ['fence_segment', 'wall_segment', 'bridge_segment'];
const PARTIAL_BUILDINGS = ['wall_gate', 'wall_tower'];

test('P2 single-copy partial buildings: stored once under human in races/human/buildings.json with partialOnly: true and empty shared/other-race tables', () => {
  const humanDisk = JSON.parse(fs.readFileSync(path.resolve('src/data/races/human/buildings.json'), 'utf8'));
  const sharedBldDisk = JSON.parse(fs.readFileSync(path.resolve('src/data/shared/buildings.json'), 'utf8'));
  const sharedLsDisk = JSON.parse(fs.readFileSync(path.resolve('src/data/shared/linearStructures.json'), 'utf8'));

  assert.deepEqual(sharedBldDisk.buildings, {}, 'shared/buildings.json has no default buildings');
  assert.deepEqual(sharedLsDisk.types, {}, 'shared/linearStructures.json has no default linear structures');
  for (const rId of ['almasir', 'katiler', 'nefrolai', 'takdik']) {
    const otherDisk = JSON.parse(fs.readFileSync(path.resolve(`src/data/races/${rId}/buildings.json`), 'utf8'));
    assert.deepEqual(otherDisk.buildings, {}, `${rId} buildings.json starts empty`);
    assert.deepEqual(otherDisk.linearStructures, {}, `${rId} linearStructures starts empty`);
  }

  for (const id of [...PARTIAL_SEGMENTS, ...PARTIAL_BUILDINGS]) {
    assert.ok(humanDisk.buildings[id], `${id} must exist ONCE in races/human/buildings.json`);
    assert.equal(humanDisk.buildings[id].race, 'human', `${id} must belong to human`);
    assert.equal(humanDisk.buildings[id].partialOnly, true, `${id} must carry partialOnly: true`);
  }
  assert.equal(humanDisk.buildings.watchtower?.race, 'human', 'watchtower belongs to human');
  assert.equal(humanDisk.buildings.guard_tower?.race, 'human', 'guard_tower belongs to human');

  for (const id of PARTIAL_BUILDINGS) {
    assert.equal(humanDisk.linearStructures[id]?.kind, 'building', `${id} must exist in races/human/buildings.json linearStructures with kind="building"`);
    assert.equal(humanDisk.linearStructures[id]?.buildingDef, undefined, `${id} must NOT duplicate buildingDef`);
  }
  for (const lid of ['fence', 'walkable_wall', 'stone_bridge']) {
    assert.equal(humanDisk.linearStructures[lid]?.kind, 'segment', `${lid} must have kind="segment"`);
    assert.equal(humanDisk.linearStructures[lid]?.segmentBuildingDef, undefined, `${lid} must NOT duplicate segmentBuildingDef`);
  }

  // Runtime contract: dataRegistry.getBuildings().buildings resolves all of them with partialOnly: true
  const runtimeBlds = dataRegistry.getBuildings().buildings;
  for (const id of [...PARTIAL_SEGMENTS, ...PARTIAL_BUILDINGS]) {
    assert.ok(runtimeBlds[id], `runtime buildings must resolve ${id}`);
    assert.equal(runtimeBlds[id].race, 'human', `${id} runtime race must be human`);
    assert.equal(runtimeBlds[id].partialOnly, true, `${id} must have partialOnly: true`);
    assert.equal(isPartialOnly(runtimeBlds[id]), true);
  }
  assert.equal(isPartialOnly(runtimeBlds.watchtower), false);
  assert.equal(isPartialOnly(runtimeBlds.guard_tower), false);
});

test('P2 normalization & validation: ground walkable derives overridesBlockers and supports maxCrossDepth', () => {
  const wGround = normalizeWalkableConfig({ layer: 'ground', freeEntryAtEnds: true });
  assert.deepEqual(wGround.overridesBlockers, ['water'], 'ground walkable automatically derives water override');

  const wTop = normalizeWalkableConfig({ layer: 'wallTop', overridesBlockers: ['water'] });
  assert.deepEqual(wTop.overridesBlockers, [], 'wallTop walkable does not override water');

  const bridgeInf = normalizeLinearStructureType({
    id: 'test_bridge',
    kind: 'segment',
    mode: 'single',
    stretchToFit: true,
    segmentBuildingId: 'bridge_segment',
    segmentLength: 10,
    segmentWidth: 5,
    walkable: { layer: 'ground', freeEntryAtEnds: true },
    maxCrossDepth: null
  });
  assert.equal(bridgeInf.maxCrossDepth, null);
  assert.equal(bridgeInf.segmentWidth, 5);

  const bridgeLimited = normalizeLinearStructureType({
    id: 'shallow_bridge',
    kind: 'segment',
    mode: 'single',
    stretchToFit: true,
    segmentBuildingId: 'bridge_segment',
    segmentLength: 10,
    walkable: { layer: 'ground', freeEntryAtEnds: true },
    maxCrossDepth: 6.5
  });
  assert.equal(bridgeLimited.maxCrossDepth, 6.5);

  const ls = dataRegistry.getLinearStructures();
  const bMap = dataRegistry.getBuildings().buildings;
  const lsIssues = validateLinearStructures(ls, bMap).filter((i) => i.level === 'error');
  const slotIssues = validateBuildingSlotsAndPartials(bMap, dataRegistry.getBuildingSkins()).filter((i) => i.level === 'error');
  assert.deepEqual(lsIssues, []);
  assert.deepEqual(slotIssues, []);
});

test('P2 Lab UI: Buildings tab hides partialOnly, Partial Buildings renders both kinds, Add-ons groups partialBases and removes Add Slots button', () => {
  const stateManager = {
    buildingsData: dataRegistry.getBuildings(),
    linearStructuresData: dataRegistry.getLinearStructures(),
    unitStatsData: dataRegistry.getUnitStats()
  };

  const leftHtml = renderBuildingsLeftListHtml(stateManager, 'watchtower');
  assert.ok(leftHtml.includes('watchtower'), 'normal buildings appear in Buildings tab');
  assert.equal(leftHtml.includes('wall_gate'), false, 'partialOnly wall_gate hidden from Buildings tab');
  assert.equal(leftHtml.includes('wall_segment'), false, 'partialOnly wall_segment hidden from Buildings tab');

  const segHtml = renderLinearStructuresRightInspectorHtml(stateManager, 'stone_bridge');
  assert.equal(segHtml.includes('ub-ls-segment-building'), false, 'no separate Segment Building selector');
  assert.equal(segHtml.includes('data-ls-cost'), false, 'no cost/time override on partial buildings');
  assert.ok(segHtml.includes('data-bld-field="footprintLength"') && segHtml.includes('data-bld-field="footprintWidth"'), 'segment shows the full building parameters (length + width)');
  assert.ok(segHtml.includes('Max Cross Depth / Height (m)') && segHtml.includes('Infinity'), 'bridge shows maxCrossDepth + Infinity');
  assert.equal(segHtml.includes('overridesBlockers'), false, 'no manual overridesBlockers UI');

  const bldHtml = renderLinearStructuresRightInspectorHtml(stateManager, 'wall_gate');
  assert.ok(bldHtml.includes('Construction &amp; Stats') || bldHtml.includes('Construction & Stats'), 'building kind reuses general building editor');

  const addonsHtml = renderAddonsRightInspectorHtml(stateManager, 'citadel');
  assert.equal(addonsHtml.includes('ub-btn-addon-add-slot'), false, 'top Add Slots button removed');
  assert.ok(addonsHtml.includes('ub-addon-feature-select'), 'features dropdown present');
});

test('walkable surface is a building property: a segment structure derives its layer from its piece building', () => {
  const base = { id: 'x', mode: 'stretch', segmentBuildingId: 'x_piece', segmentLength: 5 };
  const wall = normalizeLinearStructureType({ ...base, walkable: { layer: 'ground' }, segmentBuildingDef: { id: 'x_piece', walkableTop: true } });
  assert.equal(wall.walkable.layer, 'wallTop', 'walkableTop piece => wallTop layer, whatever the stale layer says');
  const deck = normalizeLinearStructureType({ ...base, segmentBuildingDef: { id: 'x_piece', walkableDeck: true } });
  assert.equal(deck.walkable.layer, 'ground', 'walkableDeck piece => ground layer');
  assert.deepEqual(deck.walkable.overridesBlockers, ['water']);
  const none = normalizeLinearStructureType({ ...base, walkable: { layer: 'wallTop' }, segmentBuildingDef: { id: 'x_piece' } });
  assert.equal(none.walkable, null, 'piece building not walkable => structure not walkable');
});
