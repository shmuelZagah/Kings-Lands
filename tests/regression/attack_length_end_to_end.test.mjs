import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readEngineConfig } from '../helpers/loadData.mjs';
import { GameState } from '../../src/sim/gameState.js';
import { dataRegistry } from '../../src/data/dataRegistry.js';
import { applySimSnapshot } from '../../src/sim/simConfig.js';
import { ModelFactory } from '../../src/render/modelFactory.js';
import { UnitRenderer } from '../../src/render/unitRenderer.js';
import { buildCombinedVisualsData } from '../../src/tools/heroes/heroStateManager.js';
import { defaultUnitsVisuals, defaultHeroesData } from '../../src/data/defaults.js';

// Lab "Attack Length" (stored as windupTicks) -> real sim -> real UnitRenderer: the clip must be slowed so its hit lands when the sim's hit lands.
for (const unit of ['swordsman', 'spearman', 'cavalry']) {
  test(`attack length 3 s stretches the ${unit} attack clip to the sim hit`, () => {
    const us = dataRegistry.getUnitStats();
    const before = us.units[unit].windupTicks;
    us.units[unit].windupTicks = 60;
    assert.ok(dataRegistry.commitWorking({ unitStats: us }, { reason: 'test' }).ok);
    try {
      applySimSnapshot(dataRegistry.getSimSnapshot());
      const gs = new GameState(readEngineConfig());
      gs.enemyAi.setMode('off');
      const mk = (team, x) => gs.spawnCompany({ name: 't' + team, team, unitType: unit, count: 1, spawnMetersX: x, spawnMetersZ: 1750, facingDir: team === 1 ? 256 : 768, speedFx: 148, hp: 4000 });
      const a = mk(1, 1750); mk(2, 1752.2);
      const ent = gs.entities.get(a.memberIds[0]);
      const combined = buildCombinedVisualsData(defaultUnitsVisuals, defaultHeroesData);
      const ur = new UnitRenderer({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(45, 1.33, 1, 1800), modelFactory: new ModelFactory(combined), animationsData: combined.animations, simBridge: { getEconomyState: () => ({ companyStates: {} }) } });
      const prev = { isCompanySelected: () => false, isCompanyHovered: () => false, isEnemyCompanyHovered: () => false };
      let startTick = -1, simHitTick = -1, speedAtStart = 0, clipStillPlayingAtHit = false;
      for (let t = 0; t < 120 && simHitTick < 0; t++) {
        gs.stepTick([]);
        const w = ent.windupTicks | 0;
        const st = { id: ent.id, x: ent.x / 1024, y: 0, z: ent.z / 1024, yawRad: 0, hp: ent.hp, maxHp: 4000, animState: ent.animState, team: 1, role: 0, companyId: a.id, unitTypeIdx: ent.unitTypeIdx, windupTicks: w };
        for (let f = 0; f < 3; f++) ur.update([st], 1 / 60, prev, null);
        const L = ur.unitActors.get(ent.id)?.animator?.upperLayer;
        if (startTick < 0 && w === 60) { startTick = t; speedAtStart = L.speed; assert.ok(L.active); }
        if (startTick >= 0 && w === 1) { simHitTick = t; clipStillPlayingAtHit = L.active; }
      }
      assert.ok(startTick >= 0, 'sim must start a 60-tick swing');
      assert.equal(simHitTick - startTick, 59);
      assert.ok(speedAtStart > 0 && speedAtStart < 0.25, `clip must be slowed ~6x, speed was ${speedAtStart}`);
      assert.ok(clipStillPlayingAtHit, 'attack clip must still be playing when the sim hit lands');
    } finally {
      us.units[unit].windupTicks = before;
      dataRegistry.commitWorking({ unitStats: us }, { reason: 'test restore' });
      applySimSnapshot(dataRegistry.getSimSnapshot());
    }
  });
}
