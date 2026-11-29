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

export function renderFirePointsHtml(bDef, sharedWatchtower, selectedId = null) {
  const fps = firePointsOf(bDef, sharedWatchtower);
  const sel = fps.find((p) => p.id === selectedId) || fps[0] || null;
  const maxLevel = getBuildingLevelCount(bDef);
  const btn = 'rounded-lg border px-2 py-0.5 text-[10px] font-extrabold cursor-pointer transition';
  let body = '<div class="text-[10.5px] text-slate-400">No fire points: this building does not shoot. Add one, then place it on the building in the animation lab (Rig mode).</div>';
  if (sel) {
    // Per-level modifiers: one compact row per modifier + ONE dropdown to add another (only levels that have none yet).
    const minLv = sel.minLevel || 1;
    const modLevels = Object.keys(sel.levelStats || {}).map(Number).filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
    const freeLevels = [];
    for (let lv = minLv + 1; lv <= maxLevel; lv++) if (!modLevels.includes(lv)) freeLevels.push(lv);
    const rows = modLevels.map((lv) => {
      const own = sel.levelStats[lv] || {};
      const keys = FIRE_STAT_KEYS.filter((k) => own[k] !== undefined);
      const addable = FIRE_STAT_KEYS.filter((k) => own[k] === undefined);
      const beyond = lv > maxLevel ? '<span class="text-[9px] text-amber-400">beyond max level</span>' : '';
      return `<div class="rounded-lg border border-sky-500/40 bg-sky-950/20 p-1.5 flex flex-col gap-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10.5px] font-bold text-sky-300">Lv ${lv} ${beyond}</span>
          <span class="flex items-center gap-1">
            ${addable.length ? `<select data-fp-mod-addstat="${lv}" class="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[10px] text-slate-200"><option value="">+ stat…</option>${addable.map((k) => `<option value="${k}">${STAT_LABELS[k]}</option>`).join('')}</select>` : ''}
            <button type="button" data-fp-del-mod="${lv}" title="Delete modifier" class="${btn} border-rose-500/60 bg-rose-950/60 text-rose-200 hover:bg-rose-800/70">×</button>
          </span>
        </div>
        <div class="grid grid-cols-3 gap-1.5">${keys.map((k) => numField(`data-fp-mod="${k}" data-fp-lv="${lv}"`, STAT_LABELS[k], own[k], STAT_STEP[k])).join('')}</div></div>`;
    });
    const levelRows = [
      `<div class="text-[10.5px] text-emerald-300">Appears at Lv ${minLv} with the base stats above.</div>`,
      ...rows,
      freeLevels.length
        ? `<select data-fp-add-mod class="rounded border border-sky-400/60 bg-sky-500/10 px-2 py-1 text-[10.5px] font-bold text-sky-300"><option value="">+ Add modifier at level…</option>${freeLevels.map((lv) => `<option value="${lv}">Level ${lv}</option>`).join('')}</select>`
        : '<div class="text-[10px] text-slate-500">All levels already have a modifier (or the building has no higher level).</div>'
    ];
    body = `
      <div class="flex items-center gap-2">
        <select data-fp-select class="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-bold text-slate-100">
          ${fps.map((p) => `<option value="${esc(p.id)}" ${p.id === sel.id ? 'selected' : ''}>${esc(p.name || p.id)} · from Lv ${p.minLevel || 1}${p.enabled === false ? ' · off' : ''}</option>`).join('')}
        </select>
        <button type="button" data-fp-delete="${esc(sel.id)}" class="${btn} border-rose-500/60 bg-rose-950/60 text-rose-200 hover:bg-rose-800/70">Delete fire point</button>
      </div>
      <div class="grid grid-cols-4 gap-1.5 items-end">
        <label class="col-span-2 flex flex-col gap-0.5"><span class="text-[10px] font-semibold text-slate-400">Name</span>
          <input type="text" data-fp-field="name" value="${esc(sel.name || sel.id)}" class="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-bold text-slate-100 outline-none focus:border-amber-400"></label>
        ${numField('data-fp-field="minLevel"', 'Appears at level', sel.minLevel || 1, 1, 1)}
        <label class="flex items-center gap-1 pb-1 text-[10.5px] text-slate-300"><input type="checkbox" data-fp-field="enabled" ${sel.enabled === false ? '' : 'checked'}> enabled</label>
      </div>
      <div class="text-[10px] font-extrabold text-amber-300">Base stats (at the level it appears)</div>
      <div class="grid grid-cols-3 gap-1.5">${FIRE_STAT_KEYS.map((k) => numField(`data-fp-field="${k}"`, STAT_LABELS[k], sel[k], STAT_STEP[k])).join('')}</div>
      <div class="text-[10px] font-extrabold text-sky-300">Level modifiers</div>
      <div class="flex flex-col gap-1">${levelRows.join('')}</div>`;
  }
  return `<div class="rounded-xl border border-amber-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2" data-fp-root="1">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs font-black text-amber-300">🏹 Fire points <span class="font-normal text-slate-400">· ${fps.length} · stats and levels (position: ${'animation lab, Rig'})</span></span>
      <button type="button" data-fp-add="1" class="${btn} border-emerald-400/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25">+ Add fire point</button>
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

  root.querySelector('[data-fp-select]')?.addEventListener('change', (e) => { state.selectedFirePointId = e.target.value; ctx.rerender(); });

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
    p.levelStats[lv] = { damage: fireStatsAtLevel(p, Number(lv)).damage };   // starts with one stat; add more with "+ stat"
    done(true);
  });
  root.querySelectorAll('[data-fp-mod-addstat]').forEach((sel0) => {
    sel0.addEventListener('change', () => {
      const { p } = current();
      const lv = sel0.getAttribute('data-fp-mod-addstat');
      const k = sel0.value;
      if (!p?.levelStats?.[lv] || !k) return;
      p.levelStats[lv][k] = fireStatsAtLevel(p, Number(lv))[k];
      done(true);
    });
  });
  root.querySelectorAll('[data-fp-del-mod]').forEach((b0) => {
    b0.addEventListener('click', () => {
      const { p } = current();
      if (!p?.levelStats) return;
      delete p.levelStats[b0.getAttribute('data-fp-del-mod')];
      if (!Object.keys(p.levelStats).length) delete p.levelStats;
      done(true);
    });
  });
  root.querySelectorAll('[data-fp-mod]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const { p } = current();
      const lv = inp.getAttribute('data-fp-lv');
      if (!p?.levelStats?.[lv] || !Number.isFinite(Number(inp.value))) return;
      p.levelStats[lv][inp.getAttribute('data-fp-mod')] = Number(inp.value);
      done(false);
    });
  });
}
