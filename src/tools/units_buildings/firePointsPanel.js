/**
 * Units & Buildings lab: fire points of a building (arrow shooting points) - add / delete, base combat stats and
 * per-level modifiers. The Studio only MOVES fire points; everything about how they shoot lives here.
 *
 * Data: `buildings.<id>.parts[]` with kind 'fire_point' (schema: src/data/buildingParts.js).
 *   minLevel = the building level at which the point first exists (with its base stats)
 *   levelStats["<level>"] = stat overrides from that level on (only the edited stats are stored)
 * Editing a building that still uses the old built-in tower converts the tower into parts first
 * (legacyPartsFromDef), so nothing changes behaviour by merely opening this panel.
 */
import { newPart, legacyPartsFromDef, fireStatsAtLevel, getBuildingLevelCount, FIRE_STAT_KEYS } from '../../data/buildingParts.js';

const STAT_LABELS = {
  range: 'Range (m)',
  damage: 'Damage',
  reloadMinTicks: 'Reload min (ticks)',
  reloadMaxTicks: 'Reload max (ticks)',
  volleyCount: 'Arrows / shot',
  elevationRangeBonus: 'Range bonus (m)'
};
const STAT_STEP = { range: 1, damage: 1, reloadMinTicks: 1, reloadMaxTicks: 1, volleyCount: 1, elevationRangeBonus: 0.5 };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v));

/** Fire points as they are now (stored parts, or the old tower converted for display). */
export function firePointsOf(bDef, sharedWatchtower) {
  const parts = Array.isArray(bDef?.parts) ? bDef.parts : legacyPartsFromDef(bDef, sharedWatchtower);
  return parts.filter((p) => p.kind === 'fire_point');
}

function numField(attrs, label, value, step, min = 0) {
  return `<label class="flex flex-col gap-0.5"><span class="truncate text-[10px] font-semibold text-slate-400">${label}</span>
    <input type="number" ${attrs} value="${value ?? 0}" step="${step}" min="${min}" class="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-bold text-slate-100 outline-none focus:border-amber-400"></label>`;
}

export function renderFirePointsHtml(bDef, sharedWatchtower, selectedId = null, scope = 'base') {
  const fps = firePointsOf(bDef, sharedWatchtower);
  const sel = fps.find((p) => p.id === selectedId) || fps[0] || null;
  const maxLevel = getBuildingLevelCount(bDef);
  const btn = 'rounded-lg border px-2 py-0.5 text-[10px] font-extrabold cursor-pointer transition';
  const inp = 'rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-xs font-bold text-slate-100 outline-none focus:border-amber-400';
  let body = '<div class="text-[10.5px] text-slate-400">No fire points: this building does not shoot.</div>';
  if (sel) {
    // ONE stat grid. A dropdown picks what it edits: the base stats or one level modifier. Same square, no extra blocks.
    const minLv = sel.minLevel || 1;
    const modLevels = Object.keys(sel.levelStats || {}).map(Number).filter(Number.isFinite).sort((x, y) => x - y);
    const freeLevels = [];
    for (let lv = minLv + 1; lv <= maxLevel; lv++) if (!modLevels.includes(lv)) freeLevels.push(lv);
    const modLv = scope !== 'base' && modLevels.includes(Number(scope)) ? Number(scope) : null;
    const own = modLv ? sel.levelStats[modLv] || {} : null;
    const shown = modLv ? fireStatsAtLevel(sel, modLv) : sel;
    const inheritedBelow = modLv ? fireStatsAtLevel(sel, modLv - 1) : null;
    const fields = FIRE_STAT_KEYS.map((k) => {
      if (!modLv) return numField(`data-fp-field="${k}"`, STAT_LABELS[k], sel[k], STAT_STEP[k]);
      const changed = own[k] !== undefined;
      return `<label class="flex flex-col gap-0.5"><span class="truncate text-[10px] font-semibold ${changed ? 'text-sky-300' : 'text-slate-500'}">${STAT_LABELS[k]}${changed ? ' ●' : ''}</span>
        <input type="number" data-fp-mod="${k}" data-fp-lv="${modLv}" data-fp-inh="${inheritedBelow[k]}" value="${shown[k] ?? 0}" step="${STAT_STEP[k]}" min="0" class="w-full rounded border ${changed ? 'border-sky-400/70' : 'border-slate-800 text-slate-500'} bg-slate-900 px-2 py-1 text-xs font-bold text-slate-100 outline-none focus:border-amber-400"></label>`;
    });
    const scopeOpts = [`<option value="base" ${!modLv ? 'selected' : ''}>Base · Lv ${minLv}</option>`,
      ...modLevels.map((lv) => `<option value="${lv}" ${lv === modLv ? 'selected' : ''}>Modifier · Lv ${lv}${lv > maxLevel ? ' (beyond max)' : ''}</option>`)].join('');
    body = `
      <div class="flex items-center gap-1.5">
        <select data-fp-select class="min-w-0 flex-1 ${inp}">
          ${fps.map((p) => `<option value="${esc(p.id)}" ${p.id === sel.id ? 'selected' : ''}>${esc(p.name || p.id)}${p.enabled === false ? ' · off' : ''}</option>`).join('')}
        </select>
        <input type="text" data-fp-field="name" value="${esc(sel.name || sel.id)}" title="Rename" class="w-28 ${inp}">
        <label class="flex items-center gap-1 text-[10.5px] text-slate-300" title="Enabled"><input type="checkbox" data-fp-field="enabled" ${sel.enabled === false ? '' : 'checked'}>on</label>
        <button type="button" data-fp-delete="${esc(sel.id)}" title="Delete fire point" class="${btn} border-rose-500/60 bg-rose-950/60 text-rose-200 hover:bg-rose-800/70">×</button>
      </div>
      <div class="flex items-center gap-1.5">
        <select data-fp-scope class="min-w-0 flex-1 ${inp}">${scopeOpts}</select>
        ${modLv ? `<button type="button" data-fp-del-mod="${modLv}" title="Delete this modifier" class="${btn} border-rose-500/60 bg-rose-950/60 text-rose-200 hover:bg-rose-800/70">×</button>` : ''}
        <select data-fp-add-mod ${freeLevels.length ? '' : 'disabled'} class="rounded border border-sky-400/60 bg-sky-500/10 px-1.5 py-1 text-[10.5px] font-bold text-sky-300"><option value="">+ Modifier…</option>${freeLevels.map((lv) => `<option value="${lv}">Lv ${lv}</option>`).join('')}</select>
        ${modLv ? '' : `<label class="flex items-center gap-1 text-[10.5px] text-slate-400" title="Level at which this point appears">from Lv <input type="number" data-fp-field="minLevel" value="${minLv}" min="1" max="${maxLevel}" class="w-12 ${inp}"></label>`}
      </div>
      <div class="grid grid-cols-3 gap-1.5">${fields.join('')}</div>`;
  }
  return `<div class="rounded-xl border border-amber-500/40 bg-slate-950/75 p-2 flex flex-col gap-1.5" data-fp-root="1">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-black text-amber-300">🏹 Fire points <span class="font-normal text-slate-400">· ${fps.length}</span></span>
      <button type="button" data-fp-add="1" class="${btn} border-emerald-400/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25">+ Add</button>
    </div>${body}</div>`;
}

/**
 * ctx: { getBDef(), getShared(), getState(): {selectedFirePointId}, save(), rerender(), toast(msg) }
 * All edits go through ensureStored() so the building is converted from the old tower first.
 */
export function bindFirePointsEvents(rootEl, ctx) {
  const root = rootEl?.querySelector('[data-fp-root]');
  if (!root) return;
  const state = ctx.getState();

  const stored = () => {
    const b = ctx.getBDef();
    if (!b) return null;
    if (!Array.isArray(b.parts)) b.parts = clone(legacyPartsFromDef(b, ctx.getShared()));
    return b;
  };
  const current = () => {
    const b = stored();
    return b ? { b, p: b.parts.find((q) => q.kind === 'fire_point' && q.id === state.selectedFirePointId) || b.parts.find((q) => q.kind === 'fire_point') } : { b: null, p: null };
  };
  const done = (rerender) => { ctx.save(); if (rerender) ctx.rerender(); };

  root.querySelector('[data-fp-select]')?.addEventListener('change', (e) => { state.selectedFirePointId = e.target.value; state.fpScope = 'base'; ctx.rerender(); });
  root.querySelector('[data-fp-scope]')?.addEventListener('change', (e) => { state.fpScope = e.target.value; ctx.rerender(); });

  root.querySelector('[data-fp-add]')?.addEventListener('click', () => {
    const b = stored();
    if (!b) return;
    const p = newPart('fire_point', { id: 'fire', name: 'Fire point', pos: [0, 6.5, 0] }, b.parts);
    b.parts.push(p);
    state.selectedFirePointId = p.id;
    ctx.toast?.('Fire point added. Place it on the building in the animation lab (Rig mode).');
    done(true);
  });

  root.querySelector('[data-fp-delete]')?.addEventListener('click', (e) => {
    const b = stored();
    const id = e.currentTarget.getAttribute('data-fp-delete');
    if (!b) return;
    b.parts = b.parts.filter((q) => q.id !== id);
    for (const q of b.parts) if (q.parent === id) q.parent = null;
    state.selectedFirePointId = null;
    done(true);
  });

  root.querySelectorAll('[data-fp-field]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const { p } = current();
      if (!p) return;
      const f = inp.getAttribute('data-fp-field');
      if (f === 'name') p.name = inp.value.trim() || p.id;
      else if (f === 'enabled') p.enabled = Boolean(inp.checked);
      else if (f === 'minLevel') p.minLevel = Math.max(1, Math.round(Number(inp.value)) || 1);
      else if (Number.isFinite(Number(inp.value))) p[f] = Number(inp.value);
      if (f === 'reloadMinTicks' && p.reloadMaxTicks < p.reloadMinTicks) p.reloadMaxTicks = p.reloadMinTicks;
      done(f === 'minLevel' || f === 'name' || f === 'enabled' || f === 'reloadMinTicks');
    });
  });

  root.querySelector('[data-fp-add-mod]')?.addEventListener('change', (e) => {
    const { p } = current();
    const lv = e.target.value;
    if (!p || !lv) return;
    p.levelStats = p.levelStats || {};
    p.levelStats[lv] = { damage: fireStatsAtLevel(p, Number(lv)).damage };   // starts with one stat; edit any field to add more
    state.fpScope = String(lv);
    done(true);
  });
  root.querySelectorAll('[data-fp-del-mod]').forEach((b0) => {
    b0.addEventListener('click', () => {
      const { p } = current();
      if (!p?.levelStats) return;
      delete p.levelStats[b0.getAttribute('data-fp-del-mod')];
      if (!Object.keys(p.levelStats).length) delete p.levelStats;
      state.fpScope = 'base';
      done(true);
    });
  });
  root.querySelectorAll('[data-fp-mod]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const { p } = current();
      const lv = inp.getAttribute('data-fp-lv');
      if (!p?.levelStats?.[lv] || !Number.isFinite(Number(inp.value))) return;
      const k = inp.getAttribute('data-fp-mod');
      if (Number(inp.value) === Number(inp.getAttribute('data-fp-inh')) && Object.keys(p.levelStats[lv]).length > 1) delete p.levelStats[lv][k];   // back to inherited
      else p.levelStats[lv][k] = Number(inp.value);
      done(true);
    });
  });
}
