/**
 * Map editor <-> hitbox lab glue (mixed into MapEditorApp.prototype).
 * Hitboxes of an object TYPE live in `mapState.propColliders[propType]` (saved with the map); every placed copy of that type
 * uses them with its own position / rotation / scale. The "show hitboxes" toggle draws them over the placed objects.
 */
import * as THREE from 'three';
import { openHitboxLab } from '../hitbox/hitboxLab.js';
import { hasColliders, normalizeColliders } from '../../data/colliders.js';
import { createDecorativePropMesh } from './mapStateManager.js';

const COLORS = [0x38bdf8, 0xf472b6, 0xfacc15, 0x4ade80, 0xa78bfa, 0xfb923c];

export const propHitboxMethods = {
  _propColliders(propType) {
    return this.mapState.propColliders?.[propType] || [];
  },

  _propDisplayName(propType) {
    const a = (this.mapState.customPropAssets || []).find((x) => x.id === propType);
    return a?.name || String(propType).replace(/_/g, ' ');
  },

  /** Opens the hitbox lab for an object type; Save stores the list in the map. */
  _openHitboxLab(propType) {
    if (!propType || this._hitboxLab) return;
    this._hitboxLab = openHitboxLab({
      title: this._propDisplayName(propType),
      createModel: () => createDecorativePropMesh({ propType, scale: 1, rotY: 0, x: 0, z: 0 }, this.mapState.customPropAssets),
      colliders: this._propColliders(propType),
      onSave: (list) => {
        this.pushUndoSnapshot();
        const table = (this.mapState.propColliders = { ...(this.mapState.propColliders || {}) });
        const clean = normalizeColliders(list);
        if (clean.length) table[propType] = clean; else delete table[propType];
        this._rebuildHitboxOverlay();
        this._renderSidebarInspector?.();
        this._renderRightPanel?.();
      },
      onClose: () => { this._hitboxLab = null; }
    });
  },

  _setShowHitboxes(on) {
    this.showHitboxes = Boolean(on);
    this._rebuildHitboxOverlay();
    this._renderRightPanel?.();
  },

  /** Translucent boxes over every placed object whose type has hitboxes (only while "show hitboxes" is on). */
  _rebuildHitboxOverlay() {
    if (!this.scene) return;
    if (!this._hitboxGroup) { this._hitboxGroup = new THREE.Group(); this.scene.add(this._hitboxGroup); }
    const g = this._hitboxGroup;
    for (const c of [...g.children]) { g.remove(c); c.traverse((n) => { n.geometry?.dispose?.(); n.material?.dispose?.(); }); }
    const table = this.mapState.propColliders || {};
    if (!this.showHitboxes || !Object.keys(table).length) return;
    for (const p of this.mapState.decorativeProps || []) {
      const list = table[p.propType];
      if (!hasColliders(list)) continue;
      const mesh = this._propMeshById?.get(p.id);
      const baseY = mesh ? mesh.position.y : this._sampleEditorGroundY(p.x, p.z);
      // same transform as the object itself (position, tilt + yaw, scale), so a hitbox follows exactly how the object stands
      const holder = new THREE.Group();
      holder.position.set(p.x, baseY, p.z);
      holder.rotation.order = 'YXZ';
      holder.rotation.set(Number(p.rotX) || 0, Number(p.rotY) || 0, Number(p.rotZ) || 0);
      const sc = Number(p.scale) || 1;
      const k = Array.isArray(p.scaleXYZ) ? p.scaleXYZ : [1, 1, 1];
      holder.scale.set(sc * (Number(k[0]) || 1), sc * (Number(k[1]) || 1), sc * (Number(k[2]) || 1));   // per-axis stretch, same as the object
      g.add(holder);
      list.forEach((c, i) => {
        if (c.enabled === false) return;
        const geom = c.shape === 'circle' ? new THREE.CylinderGeometry(0.5, 0.5, 1, 28) : new THREE.BoxGeometry(1, 1, 1);
        const color = COLORS[i % COLORS.length];
        const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false }));
        m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), new THREE.LineBasicMaterial({ color })));
        m.scale.set(c.size[0], c.size[1], c.shape === 'circle' ? c.size[0] : c.size[2]);
        m.position.set(...c.pos);
        m.rotation.order = 'YXZ';
        m.rotation.set(c.rotX || 0, c.rotY, c.rotZ || 0);
        holder.add(m);
      });
    }
  }
};
