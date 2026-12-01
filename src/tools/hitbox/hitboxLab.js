/**
 * Hitbox lab: a focused full-screen editor for the colliders (hitboxes) of ONE object (a map prop, later a building).
 * The model stands in the centre, the camera orbits around it, boxes / circles are edited with the same gizmo, tool buttons
 * and slider rows as the animation lab (gizmoController.js + inspectorPanel.js are shared, nothing is re-implemented here).
 *
 *   openHitboxLab({ title, createModel, colliders, onSave }) -> { close }
 *     createModel(): THREE.Object3D standing on y = 0 at the origin (the object exactly as it is placed at scale 1)
 *     colliders:     current list (data/colliders.js format)
 *     onSave(list):  called with the normalised list when the user presses Save
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createTransformGizmo, gizmoToolsHtml, paintGizmoTools } from '../studio/gizmoController.js';
import { transformBarRow } from '../studio/inspectorPanel.js';
import { escHtml } from '../studio/buildingPartsOutliner.js';
import { GROUND_BODY_HEIGHT, MAX_COLLIDERS, mirrorColliderX, newCollider, normalizeColliders } from '../../data/colliders.js';

const PALETTE = [0x38bdf8, 0xf472b6, 0xfacc15, 0x4ade80, 0xa78bfa, 0xfb923c];
const clone = (v) => JSON.parse(JSON.stringify(v));
const r2 = (v) => Math.round(v * 100) / 100;

export function openHitboxLab({ title = 'Hitbox', createModel, colliders = [], onSave = () => {}, onClose = () => {} }) {
  let list = normalizeColliders(clone(colliders));
  let selectedId = list[0]?.id || null;
  const undoStack = [];
  const redoStack = [];
  let dirty = false;
  let disposed = false;
  let raf = 0;

  // ------------------------------------------------------------------ layout
  const root = document.createElement('div');
  root.className = 'fixed inset-0 z-[70] flex flex-col bg-slate-950 text-slate-100';
  root.innerHTML = `
    <div class="flex items-center gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2">
      <span class="text-sm font-extrabold text-amber-300">▣ Hitbox · ${escHtml(title)}</span>
      <span class="flex-1"></span>
      <button data-hb="undo" title="Undo (Ctrl+Z)" class="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs hover:bg-slate-700 cursor-pointer">↶</button>
      <button data-hb="redo" title="Redo (Ctrl+Y)" class="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs hover:bg-slate-700 cursor-pointer">↷</button>
      <button data-hb="save" class="rounded border border-emerald-500 bg-emerald-600 px-3 py-1 text-xs font-extrabold text-white hover:bg-emerald-500 cursor-pointer">💾 Save</button>
      <button data-hb="close" title="Close" class="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs hover:bg-slate-700 cursor-pointer">✕</button>
    </div>
    <div class="flex min-h-0 flex-1">
      <aside class="flex w-56 flex-col gap-2 border-r border-slate-800 bg-slate-900/80 p-2">
        <div class="flex gap-1">
          <button data-hb="add-box" title="Add box" class="flex-1 rounded border border-slate-600 bg-slate-800 py-1 text-xs font-bold hover:bg-slate-700 cursor-pointer">＋ ▭ Box</button>
          <button data-hb="add-circle" title="Add circle" class="flex-1 rounded border border-slate-600 bg-slate-800 py-1 text-xs font-bold hover:bg-slate-700 cursor-pointer">＋ ◯ Circle</button>
        </div>
        <div class="flex gap-1">
          <button data-hb="dup" title="Duplicate (Ctrl+D)" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-xs hover:bg-slate-700 cursor-pointer">⧉</button>
          <button data-hb="mirror" title="Mirror across the centre (X) - the second pillar of a gate" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-xs hover:bg-slate-700 cursor-pointer">⇋</button>
          <button data-hb="del" title="Delete (Del)" class="flex-1 rounded border border-rose-500/50 bg-rose-950/60 py-1 text-xs text-rose-200 hover:bg-rose-800/70 cursor-pointer">✕</button>
        </div>
        <div data-hb-list class="min-h-0 flex-1 space-y-0.5 overflow-y-auto"></div>
        <div class="flex gap-1">
          <button data-view="front" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-[11px] hover:bg-slate-700 cursor-pointer">Front</button>
          <button data-view="side" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-[11px] hover:bg-slate-700 cursor-pointer">Side</button>
          <button data-view="top" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-[11px] hover:bg-slate-700 cursor-pointer">Top</button>
          <button data-view="iso" class="flex-1 rounded border border-slate-700 bg-slate-900 py-1 text-[11px] hover:bg-slate-700 cursor-pointer">3D</button>
        </div>
      </aside>
      <div data-hb-view class="relative min-w-0 flex-1 overflow-hidden">
        <div data-hb-tools class="absolute right-3 top-1/2 z-10 flex -translate-y-1/2 flex-col gap-1 rounded-lg border border-slate-700 bg-slate-900/90 p-1"></div>
      </div>
      <aside data-hb-info class="w-72 overflow-y-auto border-l border-slate-800 bg-slate-900/80 p-2"></aside>
    </div>`;
  document.body.appendChild(root);
  const q = (sel) => root.querySelector(sel);
  const viewEl = q('[data-hb-view]');

  // ------------------------------------------------------------------ 3D scene
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x0b1220);
  viewEl.insertBefore(renderer.domElement, viewEl.firstChild);
  renderer.domElement.style.display = 'block';
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 2000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2);
  sun.position.set(8, 14, 10);
  scene.add(sun);

  const model = createModel ? createModel() : new THREE.Group();
  scene.add(model);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };

  const grid = new THREE.GridHelper(40, 40, 0x475569, 0x1e293b);
  scene.add(grid);
  // a 2 m figure next to the object: the size a soldier has to fit under / past
  const ref = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, GROUND_BODY_HEIGHT - 0.6, 4, 10), new THREE.MeshStandardMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.55 }));
  scene.add(ref);

  let focus = new THREE.Vector3(0, 1.5, 0);
  let radius = 12;
  const fitCamera = (view = 'iso') => {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.isEmpty() ? new THREE.Vector3(4, 4, 4) : box.getSize(new THREE.Vector3());
    focus = box.isEmpty() ? new THREE.Vector3(0, 1.5, 0) : box.getCenter(new THREE.Vector3());
    radius = Math.max(5, Math.max(size.x, size.y, size.z) * 2.8);
    ref.position.set((box.isEmpty() ? 2 : box.max.x) + 1.4, GROUND_BODY_HEIGHT / 2, 0);
    const dir = { front: [0, 0.15, 1], side: [1, 0.15, 0], top: [0.001, 1, 0.001], iso: [0.8, 0.6, 1] }[view] || [0.8, 0.6, 1];
    const d = new THREE.Vector3(...dir).normalize().multiplyScalar(radius);
    camera.position.copy(focus).add(d);
    orbit.target.copy(focus);
    orbit.update();
  };
  fitCamera();
  // glb models may finish loading a moment later: refit once the model has a size
  let refits = 0;
  const refitTimer = setInterval(() => { if (++refits > 8 || disposed) { clearInterval(refitTimer); return; } if (!new THREE.Box3().setFromObject(model).isEmpty()) { fitCamera(); clearInterval(refitTimer); } }, 400);

  // colliders as translucent shapes; the mesh holds the transform while it is being dragged
  const shapeGroup = new THREE.Group();
  scene.add(shapeGroup);
  const meshById = new Map();
  const gizmo = createTransformGizmo(camera, renderer.domElement, scene, { size: 0.9, space: 'world', mode: 'translate' });
  const tc = gizmo.transformControls;

  function buildShapes() {
    shapeGroup.clear();
    meshById.clear();
    list.forEach((c, i) => {
      const color = PALETTE[i % PALETTE.length];
      const geom = c.shape === 'circle' ? new THREE.CylinderGeometry(0.5, 0.5, 1, 40) : new THREE.BoxGeometry(1, 1, 1);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: c.enabled === false ? 0.06 : 0.28, depthWrite: false });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geom), new THREE.LineBasicMaterial({ color })));
      mesh.userData.id = c.id;
      applyDataToMesh(c, mesh);
      shapeGroup.add(mesh);
      meshById.set(c.id, mesh);
    });
    attachGizmo();
  }
  function applyDataToMesh(c, mesh) {
    mesh.position.set(...c.pos);
    mesh.scale.set(c.size[0], c.size[1], c.shape === 'circle' ? c.size[0] : c.size[2]);
    mesh.rotation.order = 'YXZ';
    mesh.rotation.set(c.rotX || 0, c.rotY, c.rotZ || 0);
  }
  function attachGizmo() {
    const mesh = meshById.get(selectedId);
    if (!mesh || mesh.parent !== shapeGroup) { tc.detach(); return; }
    const mode = tc.getMode();
    const circle = list.find((c) => c.id === selectedId)?.shape === 'circle';
    tc.showX = tc.showY = tc.showZ = true;
    if (mode === 'rotate' && circle) { tc.showX = false; tc.showZ = false; }      // a circle stays upright, boxes can lean
    if (mode === 'scale' && circle) { tc.showY = true; }
    tc.attach(mesh);
  }

  // ------------------------------------------------------------------ data helpers
  const current = () => list.find((c) => c.id === selectedId) || null;
  function snapshot() { undoStack.push(clone(list)); if (undoStack.length > 80) undoStack.shift(); redoStack.length = 0; dirty = true; }
  function restore(from) { list = from; if (!list.some((c) => c.id === selectedId)) selectedId = list[0]?.id || null; buildShapes(); renderPanels(); }
  function undo() { if (!undoStack.length) return; redoStack.push(clone(list)); restore(undoStack.pop()); }
  function redo() { if (!redoStack.length) return; undoStack.push(clone(list)); restore(redoStack.pop()); }

  function readMesh(c) {
    const m = meshById.get(c.id);
    if (!m) return;
    c.pos = [r2(m.position.x), r2(m.position.y), r2(m.position.z)];
    c.rotY = r2(m.rotation.y);
    if (c.shape !== 'circle') { c.rotX = r2(m.rotation.x); c.rotZ = r2(m.rotation.z); }
    let sx = m.scale.x;
    let sz = m.scale.z;
    if (c.shape === 'circle') {
      if (Math.abs(sx - c.size[0]) > 1e-6) sz = sx; else sx = sz;   // whichever handle moved sets the diameter
      m.scale.set(sx, m.scale.y, sx);
    }
    c.size = [Math.max(0.05, r2(sx)), Math.max(0.05, r2(m.scale.y)), Math.max(0.05, r2(c.shape === 'circle' ? sx : sz))];
  }

  let dragging = false;
  tc.addEventListener('dragging-changed', (e) => {
    dragging = Boolean(e.value);
    orbit.enabled = !dragging;
    if (dragging) snapshot();
    else renderPanels();
  });
  tc.addEventListener('objectChange', () => { const c = current(); if (c) { readMesh(c); syncBars(c); } });
  tc.addEventListener('mode-changed', () => { paintGizmoTools(tools, tc.getMode()); attachGizmo(); });

  const tools = q('[data-hb-tools]');
  tools.innerHTML = gizmoToolsHtml({ keys: { translate: 'T', rotate: 'E', scale: 'R' } });
  tools.addEventListener('click', (e) => { const b = e.target.closest('.st-gt'); if (b) tc.setMode(b.dataset.gizmo); });
  paintGizmoTools(tools, tc.getMode());

  // ------------------------------------------------------------------ panels
  function renderList() {
    q('[data-hb-list]').innerHTML = list.map((c, i) => {
      const on = c.id === selectedId;
      const dot = `#${PALETTE[i % PALETTE.length].toString(16).padStart(6, '0')}`;
      return `<div data-row="${escHtml(c.id)}" class="flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] cursor-pointer ${on ? 'bg-amber-500/25 text-amber-100' : 'text-slate-300 hover:bg-slate-800'}">
        <span class="h-2.5 w-2.5 rounded-sm" style="background:${dot}"></span>
        <span class="min-w-0 flex-1 truncate">${c.shape === 'circle' ? '◯' : '▭'} ${escHtml(c.name)}</span>
        <button data-eye="${escHtml(c.id)}" title="On / off" class="px-1 ${c.enabled === false ? 'text-slate-600' : 'text-slate-300'} cursor-pointer">${c.enabled === false ? '○' : '●'}</button></div>`;
    }).join('') || '<div class="p-2 text-[11px] text-slate-500">＋ Box / Circle</div>';
    root.querySelectorAll('[data-row]').forEach((r) => r.addEventListener('click', (e) => {
      const eye = e.target.closest('[data-eye]');
      if (eye) { snapshot(); const c = list.find((x) => x.id === eye.dataset.eye); c.enabled = c.enabled === false; buildShapes(); renderPanels(); return; }
      selectedId = r.dataset.row; attachGizmo(); renderPanels();
    }));
    root.querySelectorAll('[data-row]').forEach((r) => r.addEventListener('dblclick', () => {
      const c = list.find((x) => x.id === r.dataset.row);
      const label = r.querySelector('span.truncate');
      const input = document.createElement('input');
      input.value = c.name;
      input.className = 'min-w-0 flex-1 rounded border border-amber-400 bg-slate-900 px-1 text-[11px] text-slate-100 outline-none';
      label.replaceWith(input); input.focus(); input.select();
      let done = false;
      const finish = (ok) => { if (done) return; done = true; if (ok && input.value.trim() && input.value.trim() !== c.name) { snapshot(); c.name = input.value.trim(); } renderPanels(); };
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
      input.addEventListener('blur', () => finish(true));
    }));
  }

  const barRange = () => { const R = Math.max(6, radius * 0.6); return { pos: { min: -R, max: R, step: 0.05 }, size: { min: 0.1, max: R * 1.6, step: 0.05 }, rot: { min: -180, max: 180, step: 1 } }; };
  function renderInfo() {
    const c = current();
    const el = q('[data-hb-info]');
    if (!c) { el.innerHTML = '<div class="p-2 text-[11px] text-slate-500">Select a hitbox</div>'; return; }
    const rg = barRange();
    const block = (label, g, vals, range, dis = () => false) => `<div class="mt-2"><div class="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">${label}</div>${[0, 1, 2].map((a) =>
      transformBarRow(g === 'rot' ? 'rot' : g === 'size' ? 'scl' : 'pos', a, { id: `hb-${g}${a}`, range, value: g === 'rot' ? r2((vals[a] * 180) / Math.PI) : r2(vals[a]), attrs: `data-hb-f="${g}" data-axis="${a}"`, disabled: dis(a) })).join('')}</div>`;
    el.innerHTML = `
      <div class="space-y-1">
        <div class="flex items-center gap-1.5"><span class="text-xs font-bold text-amber-200">${c.shape === 'circle' ? '◯' : '▭'}</span><span class="min-w-0 flex-1 truncate text-xs font-bold">${escHtml(c.name)}</span></div>
        ${block('Position (centre)', 'pos', c.pos, rg.pos)}
        ${block(c.shape === 'circle' ? 'Size (diameter · height)' : 'Size (width · height · depth)', 'size', c.size, rg.size, (a) => c.shape === 'circle' && a === 2)}
        ${block('Rotation ° (X · Y · Z)', 'rot', [c.rotX || 0, c.rotY, c.rotZ || 0], rg.rot, (a) => c.shape === 'circle' && a !== 1)}
        <div class="mt-2 rounded border border-slate-700 bg-slate-950/70 p-1.5 text-[10px] text-slate-400">Blocks soldiers from ${r2(Math.max(0, c.pos[1] - c.size[1] / 2))} m to ${r2(c.pos[1] + c.size[1] / 2)} m above the ground. A 2 m soldier walks under a box that starts higher.</div>
      </div>`;
    el.querySelectorAll('[data-hb-f]').forEach((inp) => {
      const apply = () => {
        const f = inp.dataset.hbF;
        const a = Number(inp.dataset.axis);
        const v = Number(inp.value);
        if (!Number.isFinite(v)) return;
        if (f === 'pos') c.pos[a] = v;
        else if (f === 'size') { c.size[a] = Math.max(0.05, v); if (c.shape === 'circle' && a === 0) c.size[2] = c.size[0]; }
        else c['rot' + 'XYZ'[a]] = (v * Math.PI) / 180;
        applyDataToMesh(c, meshById.get(c.id));
        syncBars(c);
      };
      if (inp.hasAttribute('data-rig-bar') || inp.id.endsWith('-range')) {
        let snapped = false;
        inp.addEventListener('input', () => { if (!snapped) { snapshot(); snapped = true; } apply(); });
        inp.addEventListener('change', () => { snapped = false; renderPanels(); });
      } else inp.addEventListener('change', () => { snapshot(); apply(); renderPanels(); });
    });
  }
  function syncBars(c) {
    const el = q('[data-hb-info]');
    const put = (f, a, v) => el.querySelectorAll(`[data-hb-f="${f}"][data-axis="${a}"]`).forEach((i) => { if (document.activeElement !== i) i.value = v; });
    for (let a = 0; a < 3; a++) { put('pos', a, r2(c.pos[a])); put('size', a, r2(c.size[a])); }
    put('rot', 0, r2(((c.rotX || 0) * 180) / Math.PI)); put('rot', 1, r2((c.rotY * 180) / Math.PI)); put('rot', 2, r2(((c.rotZ || 0) * 180) / Math.PI));
  }
  function renderPanels() { renderList(); renderInfo(); }

  // ------------------------------------------------------------------ actions
  function addShape(shape) {
    if (list.length >= MAX_COLLIDERS) return;
    snapshot();
    const b = new THREE.Box3().setFromObject(model);
    const w = b.isEmpty() ? 2 : Math.round(Math.max(1, Math.min(6, (b.max.x - b.min.x) * 0.25)) * 4) / 4;
    const c = newCollider(shape, { size: [w, 2, w], pos: [0, 1, 0] }, list);
    c.name = `${shape === 'circle' ? 'Circle' : 'Box'} ${list.length + 1}`;
    list.push(c);
    selectedId = c.id;
    buildShapes();
    renderPanels();
  }
  function dupSelected() {
    const c = current();
    if (!c || list.length >= MAX_COLLIDERS) return;
    snapshot();
    const d = newCollider(c.shape, { ...clone(c), id: `${c.id}_copy`, name: `${c.name} copy`, pos: [c.pos[0] + 1, c.pos[1], c.pos[2] + 1] }, list);
    list.push(d); selectedId = d.id; buildShapes(); renderPanels();
  }
  function mirrorSelected() {
    const c = current();
    if (!c || list.length >= MAX_COLLIDERS) return;
    snapshot();
    const d = mirrorColliderX(c, list);
    list.push(d); selectedId = d.id; buildShapes(); renderPanels();
  }
  function deleteSelected() {
    if (!current()) return;
    snapshot();
    list = list.filter((c) => c.id !== selectedId);
    selectedId = list[0]?.id || null;
    buildShapes(); renderPanels();
  }
  function save() { onSave(normalizeColliders(clone(list))); dirty = false; close(true); }

  q('[data-hb="add-box"]').onclick = () => addShape('box');
  q('[data-hb="add-circle"]').onclick = () => addShape('circle');
  q('[data-hb="dup"]').onclick = dupSelected;
  q('[data-hb="mirror"]').onclick = mirrorSelected;
  q('[data-hb="del"]').onclick = deleteSelected;
  q('[data-hb="undo"]').onclick = undo;
  q('[data-hb="redo"]').onclick = redo;
  q('[data-hb="save"]').onclick = save;
  q('[data-hb="close"]').onclick = () => close(false);
  root.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => fitCamera(b.dataset.view); });

  // click a shape in the 3D view to select it (a drag is the orbit)
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY, hot: tc.axis !== null || tc.dragging }; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!downAt || downAt.hot || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) { downAt = null; return; }
    downAt = null;
    const r = renderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects([...meshById.values()], false)[0];
    selectedId = hit ? hit.object.userData.id : selectedId;
    attachGizmo(); renderPanels();
  });

  function onKey(e) {
    if (disposed) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.code === 'KeyY') { e.preventDefault(); redo(); }
    else if (mod && e.code === 'KeyD') { e.preventDefault(); dupSelected(); }
    else if (e.code === 'Delete' || e.code === 'Backspace') { e.preventDefault(); deleteSelected(); }
    else if (e.code === 'KeyT') tc.setMode('translate');
    else if (e.code === 'KeyE') tc.setMode('rotate');
    else if (e.code === 'KeyR') tc.setMode('scale');
    else if (e.code === 'KeyF') fitCamera();
    else if (e.code === 'Escape') close(false);
    e.stopPropagation();
  }
  window.addEventListener('keydown', onKey, true);

  function resize() {
    const w = Math.max(50, viewEl.clientWidth);
    const h = Math.max(50, viewEl.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  ro?.observe(viewEl);
  window.addEventListener('resize', resize);
  resize();

  function loop() {
    if (disposed) return;
    raf = requestAnimationFrame(loop);
    orbit.update();
    renderer.render(scene, camera);
  }
  buildShapes();
  renderPanels();
  loop();

  function close(saved = false) {
    if (disposed) return;
    if (!saved && dirty && typeof window.confirm === 'function' && !window.confirm('Close without saving?')) return;
    disposed = true;
    cancelAnimationFrame(raf);
    clearInterval(refitTimer);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', resize);
    ro?.disconnect();
    tc.dispose?.();
    orbit.dispose();
    renderer.dispose();
    root.remove();
    onClose(saved);
  }

  return { close, root, getColliders: () => clone(list), _api: { addShape, dupSelected, mirrorSelected, deleteSelected, undo, redo, save, tc, get selectedId() { return selectedId; }, set selectedId(v) { selectedId = v; attachGizmo(); renderPanels(); } } };
}
