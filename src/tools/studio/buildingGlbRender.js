/**
 * Render-time GLB detail reduction & caching for building model parts.
 * Applies the selected detail preset (`original` | `high` | `medium` | `low` | `custom`)
 * when constructing Three.js templates, without touching the stored GLB asset itself.
 */

import {
  BUILDING_DETAIL_BUDGETS,
  countGlbSceneTriangles,
  exportStaticMeshToGlbBuffer
} from './buildingGlbLibrary.js';
import {
  base64ToArrayBuffer,
  loadTexturedGlbTemplate
} from '../map_editor/mapStateManager.js';

export const DETAIL_PRESETS = Object.freeze({
  original: null,
  high: BUILDING_DETAIL_BUDGETS.high,
  medium: BUILDING_DETAIL_BUDGETS.medium,
  low: BUILDING_DETAIL_BUDGETS.low
});

export const DETAIL_OPTIONS = Object.freeze([
  { id: 'original', label: 'Original' },
  { id: 'high', label: 'High · 16,000' },
  { id: 'medium', label: 'Medium · 9,000' },
  { id: 'low', label: 'Low · 4,000' },
  { id: 'custom', label: 'Custom' }
]);

const _renderTemplateCache = new Map();
const _renderPromiseCache = new Map();

function hashBase64(b64) {
  const s = String(b64 || '');
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(s.length / 2048));
  for (let i = 0; i < s.length; i += step) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}_${(h >>> 0).toString(16)}`;
}

export function resolveDetailBudget(detail = 'original', customBudget = '') {
  const mode = detail || 'original';
  if (mode === 'original') return null;
  if (mode === 'custom') {
    const n = Number(customBudget);
    if (!Number.isFinite(n) || n < 200) return BUILDING_DETAIL_BUDGETS.medium;
    return Math.min(40000, Math.round(n));
  }
  return DETAIL_PRESETS[mode] ?? null;
}

export function buildDetailKey(detail = 'original', customBudget = '') {
  const mode = detail || 'original';
  if (mode === 'custom') {
    return `custom_${resolveDetailBudget('custom', customBudget)}`;
  }
  return mode in DETAIL_PRESETS ? mode : 'original';
}

export function buildGlbRenderCacheKey(model, fitSizeOverride = null) {
  const fit = Math.max(0.1, Number(fitSizeOverride ?? model?.fitSize) || 4);
  const detailKey = buildDetailKey(model?.detail, model?.customBudget);
  const refOrHash = model?.ref ? String(model.ref) : hashBase64(model?.glbBase64);
  return `${refOrHash}__fit_${fit}__detail_${detailKey}`;
}

/**
 * Returns the binary GLB ArrayBuffer to parse for rendering at the requested detail level.
 * When `detail === 'original'` or triangle count is already <= budget, returns the original GLB buffer untouched.
 */
export async function prepareGlbRenderBuffer(model, fitSizeOverride = null) {
  if (!model) return null;
  const srcBuf = model.glbBuffer instanceof ArrayBuffer
    ? model.glbBuffer
    : base64ToArrayBuffer(model.glbBase64);
  if (!srcBuf) return null;

  const budget = resolveDetailBudget(model.detail, model.customBudget);
  if (!budget) return srcBuf;

  const [{ readGlb }, { buildStaticMeshFromScene }] = await Promise.all([
    import('../import/glbReader.js'),
    import('../import/glbToUnit.js')
  ]);

  const scene = await readGlb(srcBuf);
  const originalTriangles = countGlbSceneTriangles(scene);
  if (originalTriangles <= budget) return srcBuf;

  const fit = Math.max(0.1, Number(fitSizeOverride ?? model.fitSize) || 4);
  const mesh = buildStaticMeshFromScene(scene, {
    rotateYDeg: 0,
    budget,
    smoothNormals: true,
    fit: { mode: 'size', size: fit, anchor: 'base', offset: [0, 0, 0] }
  });
  return exportStaticMeshToGlbBuffer(mesh);
}

/**
 * Loads (or returns cached) fitted Three.js GLB template for a building model part,
 * keyed by `${refOrHash}__fit_${fit}__detail_${detailKey}` and delegated to `loadTexturedGlbTemplate`.
 */
export function loadBuildingGlbTemplate(model, fitSizeOverride = null) {
  if (!model || (!model.glbBase64 && !(model.glbBuffer instanceof ArrayBuffer))) {
    return Promise.resolve(null);
  }
  const cacheKey = buildGlbRenderCacheKey(model, fitSizeOverride);
  if (_renderTemplateCache.has(cacheKey)) {
    return Promise.resolve(_renderTemplateCache.get(cacheKey));
  }
  if (_renderPromiseCache.has(cacheKey)) {
    return _renderPromiseCache.get(cacheKey);
  }

  const fit = Math.max(0.1, Number(fitSizeOverride ?? model.fitSize) || 4);
  const promise = (async () => {
    try {
      const glbBuffer = await prepareGlbRenderBuffer(model, fit);
      if (!glbBuffer) return null;
      const tpl = await loadTexturedGlbTemplate({ id: cacheKey, glbBuffer, fitSize: fit }, fit);
      if (tpl) _renderTemplateCache.set(cacheKey, tpl);
      return tpl || null;
    } catch (err) {
      console.warn('[BuildingGlbRender] Failed preparing/loading GLB template:', err);
      return null;
    } finally {
      _renderPromiseCache.delete(cacheKey);
    }
  })();

  _renderPromiseCache.set(cacheKey, promise);
  return promise;
}
