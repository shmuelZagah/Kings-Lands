/**
 * Kings Lands — camera vs hitboxes (src/render/cameraHitboxGuard.js)
 *
 * The camera cannot fly through a hitbox (map objects and buildings with hitboxes). CameraController stays free of game rules:
 * this guard runs right after it each frame, and when the new camera position lies inside a hitbox it puts the controller back
 * to the last state that was clear (target / distance / angles, wanted and current), so the camera simply stops there.
 * Height counts fully here (the camera is in the air), unlike soldiers who only care about the 2 m above the ground.
 * The safety distance is the camera's near plane plus a little: closer than that the box would be clipped and you'd see through it.
 */
import { FX_ONE } from '../core/fx.js';
import { buildMapObstacleField, buildingFootprintsOf, footprintContainsPointFx } from '../sim/nav/obstacleField.js';
import { sampleTerrainHeightFx } from '../sim/nav/grid.js';
import { getActiveCustomMapState } from '../tools/map_editor/mapStateManager.js';
import { dataRegistry } from '../data/dataRegistry.js';

const EXTRA_CLEAR_M = 1.5;                // on top of the camera's near plane: the camera stops before the box can be seen through
// [current value, wanted value]: both are stored / restored as the CURRENT value, so the camera is not pulled on into the box afterwards
const KEYS = [['distance', 'desiredDistance'], ['yawRad', 'desiredYawRad'], ['pitchRad', 'desiredPitchRad']];

export class CameraHitboxGuard {
  constructor(worldSizeMeters = 4096) {
    this.worldSizeMeters = worldSizeMeters;
    this._mapRef = null;
    this._field = null;
    this._bldCache = new Map();           // `${id}|${x}|${z}|${facing}` -> footprints
    this._last = null;
  }

  _mapField() {
    const map = getActiveCustomMapState();
    if (map !== this._mapRef || (map && this._propColliders !== map.propColliders)) {
      this._mapRef = map;
      this._propColliders = map?.propColliders;
      this._field = buildMapObstacleField(map, (x, z) => sampleTerrainHeightFx(x, z, true, this.worldSizeMeters));
    }
    return this._field;
  }

  _buildingFootprints(b) {
    const colliders = dataRegistry.getBuilding?.(b.type)?.colliders;
    if (!colliders || !colliders.length) return null;
    const xFx = Math.round(b.x * FX_ONE);
    const zFx = Math.round(b.z * FX_ONE);
    const key = `${b.id}|${xFx}|${zFx}|${b.facingDir}`;
    let fps = this._bldCache.get(key);
    if (!fps) {
      if (this._bldCache.size > 400) this._bldCache.clear();
      fps = buildingFootprintsOf(colliders, xFx, zFx, sampleTerrainHeightFx(xFx, zFx, true, this.worldSizeMeters), b.facingDir ?? 0);
      this._bldCache.set(key, fps);
    }
    return fps;
  }

  /** Is the point (metres) inside any hitbox? `buildings` = the interpolated building list (may be empty). */
  isInsideHitbox(x, y, z, buildings, clearM = 1) {
    const marginFx = Math.round(clearM * FX_ONE);
    const xFx = Math.round(x * FX_ONE);
    const yFx = Math.round(y * FX_ONE);
    const zFx = Math.round(z * FX_ONE);
    const field = this._mapField();
    for (const ox of [-marginFx, 0, marginFx]) {          // a footprint is listed in the cells it covers (+1 m), so look around the point too
      for (const oz of [-marginFx, 0, marginFx]) {
        for (const fp of field.near(xFx + ox, zFx + oz)) if (footprintContainsPointFx(fp, xFx, yFx, zFx, marginFx)) return true;
      }
    }
    for (const b of buildings || []) {
      if (!b || b.hp <= 0 || b.type === 'citadel_slot') continue;
      if (Math.abs(b.x - x) > 60 + clearM || Math.abs(b.z - z) > 60 + clearM) continue;
      const fps = this._buildingFootprints(b);
      if (fps) for (const fp of fps) if (footprintContainsPointFx(fp, xFx, yFx, zFx, marginFx)) return true;
    }
    return false;
  }

  /** Call after CameraController.update(). */
  apply(controller, buildings) {
    const p = controller.camera.position;
    const clearM = (controller.camera.near || 4.5) + EXTRA_CLEAR_M;
    if (this.isInsideHitbox(p.x, p.y, p.z, buildings, clearM)) {
      const last = this._last;
      if (!last) return;                        // never had a clear state: leave the camera alone
      controller.target.copy(last.target);
      controller.desiredTarget.copy(last.target);    // wanted = current: stop here instead of pushing on
      for (const [cur, want] of KEYS) { controller[cur] = last[cur]; controller[want] = last[cur]; }
      controller._applyCameraTransform?.(1);
      return;
    }
    const snap = { target: controller.target.clone() };
    for (const [cur] of KEYS) snap[cur] = controller[cur];
    this._last = snap;
  }
}
