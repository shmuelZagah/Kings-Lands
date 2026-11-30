/**
 * Kings Lands — Studio gizmo + orbit camera (src/tools/studio/gizmoController.js)
 *
 * Callbacks:
 *   onBeforeDrag()          the pointer went down on a gizmo handle (BEFORE three.js records the drag start) – pause the animation here
 *   onDragStart() / onDragEnd()
 *   onTransformChange(obj)  the attached object changed because of a physical drag
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

function configureLightGizmo(transformControls) {
  const gizmo = transformControls?._gizmo;
  if (!gizmo) return;
  // Remove outer yellow screen ring ('E') and multi-axis sphere ('XYZE') so hover/select never floods the model in yellow
  for (const bucket of [gizmo.gizmo?.rotate, gizmo.picker?.rotate]) {
    if (!bucket?.children) continue;
    for (let i = bucket.children.length - 1; i >= 0; i--) {
      const ch = bucket.children[i];
      if (ch?.name === 'E' || ch?.name === 'XYZE') {
        bucket.remove(ch);
        ch.geometry?.dispose?.();
        ch.material?.dispose?.();
      }
    }
  }
  // Remove infinite helper axis lines that cut across the model/viewport
  for (const helperGroup of Object.values(gizmo.helper || {})) {
    if (!helperGroup?.children) continue;
    for (let i = helperGroup.children.length - 1; i >= 0; i--) {
      const ch = helperGroup.children[i];
      helperGroup.remove(ch);
      ch.geometry?.dispose?.();
      ch.material?.dispose?.();
    }
  }
  // Keep axis rings/arrows subtle and light
  for (const group of Object.values(gizmo.gizmo || {})) {
    if (!group?.children) continue;
    for (const ch of group.children) {
      const m = ch?.material;
      if (!m) continue;
      if (ch.name === 'X' || ch.name === 'Y' || ch.name === 'Z') {
        m.opacity = 0.78;
        m._opacity = 0.78;
      } else if (ch.name === 'XY' || ch.name === 'YZ' || ch.name === 'XZ' || ch.name === 'XYZ') {
        m.opacity = 0.22;
        m._opacity = 0.22;
      }
    }
  }
}

/** The lab's look of TransformControls (no screen ring / helper lines, soft handles) – used by the animation lab and the map editor. */
export function createTransformGizmo(camera, domElement, scene, { size = 0.85, space = 'local', mode = 'rotate' } = {}) {
  const transformControls = new TransformControls(camera, domElement);
  transformControls.setSize(size);
  transformControls.setSpace(space);
  transformControls.setMode(mode);
  configureLightGizmo(transformControls);
  // three r169+: TransformControls is no longer an Object3D – its helper is what goes into the scene.
  const root = typeof transformControls.getHelper === 'function' ? transformControls.getHelper() : transformControls;
  scene.add(root);
  return { transformControls, root };
}

/** Move / Rotate / Scale tool buttons – one markup + one highlight routine shared by the animation lab and the map editor. */
const GIZMO_TOOL_DEFS = [
  { mode: 'translate', icon: '✥', title: 'Move' },
  { mode: 'rotate', icon: '⟳', title: 'Rotate' },
  { mode: 'scale', icon: '⤢', title: 'Scale' }
];
export function gizmoToolsHtml({ keys = {}, hideScale = false, scaleTitle = '' } = {}) {
  return GIZMO_TOOL_DEFS.map((t) => {
    const title = t.mode === 'scale' && scaleTitle ? scaleTitle : `${t.title}${keys[t.mode] ? ` (${keys[t.mode]})` : ''}`;
    const hide = t.mode === 'scale' && hideScale ? ' style="display:none"' : '';
    return `<button type="button" data-gizmo="${t.mode}" class="st-gt flex h-8 w-8 items-center justify-center rounded text-base"${hide} title="${title}">${t.icon}</button>`;
  }).join('');
}
export function paintGizmoTools(root, mode) {
  root?.querySelectorAll('.st-gt').forEach((b) => {
    b.className = `st-gt flex h-8 w-8 items-center justify-center rounded text-base ${b.dataset.gizmo === mode ? 'bg-sky-500 text-slate-950' : 'text-slate-300 hover:bg-slate-700'}`;
  });
}

export class GizmoController {
  constructor(camera, domElement, scene, callbacks = {}) {
    this.camera = camera;
    this.domElement = domElement;
    this.scene = scene;
    this.onTransformChange = callbacks.onTransformChange || null;
    this.onBeforeDrag = callbacks.onBeforeDrag || null;
    this.onDragStart = callbacks.onDragStart || null;
    this.onDragEnd = callbacks.onDragEnd || null;

    /** 'joint' (body joint, animated) | 'weapon_grip' (equipment offset, not animated). Set by the app. */
    this.gizmoTargetType = 'joint';
    this.isDragging = false;
    this._enabled = true;

    this.orbit = new OrbitControls(this.camera, this.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.minDistance = 1.2;
    this.orbit.maxDistance = 120;
    this.orbit.target.set(0, 1.1, 0);

    const g = createTransformGizmo(this.camera, this.domElement, this.scene);
    this.transformControls = g.transformControls;
    this._gizmoRoot = g.root;

    this.selectedObject = null;
    this.selectionHighlight = this._createJointMarker();
    this.scene.add(this.selectionHighlight);

    this._bindEvents();
    this.snapToCloseupView();
  }

  _createJointMarker() {
    // Keep a lightweight hidden placeholder so no yellow wireframe ball obscures the model
    const geom = new THREE.OctahedronGeometry(0.01, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0 });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.visible = false;
    return mesh;
  }

  _bindEvents() {
    // Capture phase on the same element runs BEFORE TransformControls' own pointerdown handler.
    // TransformControls caches the object's transform when the drag begins, so the animation must already be
    // paused (and the clean pose applied) at this moment – otherwise the first drag frame "jumps".
    this._onPointerDownCapture = () => {
      const tc = this.transformControls;
      if (tc.enabled && tc.object && tc.axis !== null) this.onBeforeDrag?.();
    };
    this.domElement.addEventListener('pointerdown', this._onPointerDownCapture, true);

    this.transformControls.addEventListener('dragging-changed', (event) => {
      this.orbit.enabled = !event.value;
      this.isDragging = Boolean(event.value);
      if (event.value) this.onDragStart?.();
      else this.onDragEnd?.();
    });

    // objectChange fires only for a physical drag (unlike 'change', which also fires on hover).
    this.transformControls.addEventListener('objectChange', () => {
      if (this.selectedObject && this.onTransformChange) {
        this._syncMarkerPosition();
        this.onTransformChange(this.selectedObject);
      }
    });
  }

  _syncMarkerPosition() {
    // Do not show a yellow wireframe overlay over the selected part; TransformControls rings/arrows mark it cleanly.
    if (this.selectionHighlight) {
      if (this.selectedObject) this.selectedObject.getWorldPosition(this.selectionHighlight.position);
      this.selectionHighlight.visible = false;
    }
  }

  attachToObject(object3d, mode = 'rotate') {
    this.selectedObject = object3d || null;
    if (!this.selectedObject) {
      this.transformControls.detach();
      this.selectionHighlight.visible = false;
      return;
    }
    this.transformControls.setMode(mode);
    if (this._enabled) this.transformControls.attach(this.selectedObject);
    else this.transformControls.detach();
    this._syncMarkerPosition();
  }

  /** Hide/show the drag handles while keeping the selection marker (used for procedural movement clips). */
  setEnabled(enabled) {
    this._enabled = Boolean(enabled);
    if (!this._enabled) this.transformControls.detach();
    else if (this.selectedObject) this.transformControls.attach(this.selectedObject);
  }

  getMode() { return this.transformControls.getMode(); }

  setGizmoMode(mode) {
    if (mode === 'rotate' || mode === 'translate' || mode === 'scale') this.transformControls.setMode(mode);
  }

  detach() {
    this.selectedObject = null;
    this.transformControls.detach();
    this.selectionHighlight.visible = false;
  }

  snapToRtsGameView(distance = 18, focusPoint = new THREE.Vector3(0, 0.8, 0)) {
    const tiltRadians = THREE.MathUtils.degToRad(50);
    this.orbit.target.copy(focusPoint);
    this.camera.position.set(
      focusPoint.x,
      focusPoint.y + distance * Math.sin(tiltRadians),
      focusPoint.z + distance * Math.cos(tiltRadians)
    );
    this.camera.lookAt(this.orbit.target);
    this.orbit.update();
  }

  snapToCloseupView() {
    this.orbit.target.set(0, 1.15, 0);
    this.camera.position.set(2.4, 2.1, 3.2);
    this.camera.lookAt(this.orbit.target);
    this.orbit.update();
  }

  update() {
    this.orbit.update();
    if (this.selectedObject) this._syncMarkerPosition();
  }

  dispose() {
    this.domElement.removeEventListener('pointerdown', this._onPointerDownCapture, true);
    this.transformControls.detach();
    this.scene.remove(this._gizmoRoot);
    this.transformControls.dispose?.();
    this.scene.remove(this.selectionHighlight);
    this.selectionHighlight.geometry.dispose();
    this.selectionHighlight.material.dispose();
    this.orbit.dispose();
  }
}
