/**
 * Kings Lands — gear pictures (src/tools/studio/gearThumbnails.js)
 *
 * One small picture per gear prefab (weapon, shield, helmet ...). It is stored on the prefab itself as
 * `thumbnailUrl` (+ `thumbnailSource`: 'auto' | 'captured') so it is saved/loaded by dataRegistry like every other
 * prefab field. `getGearThumbnail(prefabId)` is the one reader other screens use (e.g. the Weapons tab icon).
 */

import * as THREE from 'three';
import { dataRegistry } from '../../data/dataRegistry.js';

export const GEAR_THUMB_PX = 96;
/** Fixed viewing angle for automatic pictures (direction from the item to the camera). */
export const GEAR_THUMB_DIR = Object.freeze([1, 0.75, 1.15]);
const FOV = 30;

/** Small file size matters: pictures live in browser storage. WebP keeps transparency at a fraction of PNG's size. */
export function encodeThumbnail(canvas) {
  try {
    const w = canvas.toDataURL('image/webp', 0.88);
    if (typeof w === 'string' && w.startsWith('data:image/webp')) return w;
  } catch (_) { /* fall through */ }
  return canvas.toDataURL('image/png');
}

const isImageUrl = (u) => typeof u === 'string' && u.startsWith('data:image/');

export function readGearThumbnail(prefabs, id) {
  const u = prefabs?.[id]?.thumbnailUrl;
  return isImageUrl(u) ? u : '';
}

export function gearThumbnailSource(prefabs, id) {
  return prefabs?.[id]?.thumbnailSource === 'captured' ? 'captured' : (readGearThumbnail(prefabs, id) ? 'auto' : '');
}

/** Put a picture on a prefab. Returns true when something changed. */
export function writeGearThumbnail(prefabs, id, url, source = 'auto') {
  const pf = prefabs?.[id];
  if (!pf || !isImageUrl(url)) return false;
  if (pf.thumbnailUrl === url && pf.thumbnailSource === source) return false;
  pf.thumbnailUrl = url;
  pf.thumbnailSource = source;
  return true;
}

export function clearGearThumbnail(prefabs, id) {
  const pf = prefabs?.[id];
  if (!pf || !('thumbnailUrl' in pf)) return false;
  delete pf.thumbnailUrl;
  delete pf.thumbnailSource;
  return true;
}

/** The saved picture of a gear prefab ('' when it has none yet). Works for shared gear and hero prefabs. */
export function getGearThumbnail(prefabId) {
  try {
    return readGearThumbnail(dataRegistry.getCombinedVisuals()?.prefabs, prefabId);
  } catch (_) {
    return '';
  }
}

let _renderer = null;
function sharedRenderer() {
  if (!_renderer) {
    _renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    _renderer.setPixelRatio(1);
    _renderer.setSize(GEAR_THUMB_PX, GEAR_THUMB_PX, false);
  }
  return _renderer;
}

/** Centre + radius of an object, used to frame it. */
export function measureObject(group) {
  group.updateMatrixWorld?.(true);
  const box = new THREE.Box3().setFromObject(group);
  if (box.isEmpty?.()) return null;
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 0.5;
  return { center, radius };
}

/** Distance at which a sphere of `radius` fills the view. */
export function fitDistance(radius, fovDeg = FOV) {
  return (radius / Math.sin((fovDeg * Math.PI) / 360)) * 1.08;
}

/** Fixed-angle picture of an item group. The group is rendered alone on a transparent background. */
export function renderGearThumbnail(group) {
  if (!group) return '';
  group.matrixAutoUpdate = true;
  group.position.set(0, 0, 0);
  group.rotation.set(0, 0, 0);
  group.updateMatrix?.();
  const m = measureObject(group);
  if (!m) return '';
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x44505f, 1.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  key.position.set(2.5, 4, 3.5);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbcd2ff, 0.7);
  fill.position.set(-3, 1.5, 1);
  scene.add(fill);
  scene.add(group);
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.01, 200);
  const dir = new THREE.Vector3(...GEAR_THUMB_DIR).normalize();
  camera.position.copy(m.center).addScaledVector(dir, fitDistance(m.radius));
  camera.lookAt(m.center);
  const r = sharedRenderer();
  try {
    r.setClearColor?.(0x000000, 0);
    r.render(scene, camera);
    const url = encodeThumbnail(r.domElement);
    return isImageUrl(url) ? url : '';
  } finally {
    scene.remove(group);
  }
}
