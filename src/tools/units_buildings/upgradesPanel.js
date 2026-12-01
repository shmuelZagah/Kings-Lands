/**
 * Units & Buildings Lab — upgrades block of a building (src/tools/units_buildings/upgradesPanel.js)
 *
 * "Upgrades" = which global upgrades THIS building researches (`building.upgrades`: [id]). Pick one in the dropdown and press Add.
 * Each added upgrade opens (collapsed by default) into its global definition (`buildingsData.upgrades`, see data/upgradeRules.js):
 *   levels upgrade : how many levels, and per level: bonus %, cost, research time, building level needed
 *   toggle upgrade : one step with the same fields (bought once)
 * The definition is shared by every building that researches the upgrade.
 */

import { iconControlHtml, bindIconControls } from './iconPicker.js';
import { UPGRADE_EFFECTS, UPGRADE_MAX_LEVELS, normalizeUpgrades, newUpgradeLevel, getUpgrade } from '../../data/upgradeRules.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BOX = 'rounded-xl border border-emerald-500/40 bg-slate-950/75 p-2.5 flex flex-col gap-2';
const INPUT = 'rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 outline-none';
const COSTS = [['coins', 'Coins'], ['wood', 'Wood'], ['stone', 'Stone'], ['iron', 'Iron']];

function field(attr, label, value, { step = 1, min = 0, max = 99999 } = {}) {
  return `
    <label class="flex flex-col gap-0.5">
      <span class="text-[10px] font-semibold text-slate-400 truncate">${esc(label)}</span>
      <input type="number" ${attr} value="${value}" step="${step}" min="${min}" max="${max}" class="w-full ${INPUT} mono" />
    </label>`;
}

function levelHtml(up, idx, ui) {
  const lv = up.levels[idx];
  const key = `${up.id}:${idx}`;
  const open = up.mode === 'toggle' || ui.openUpgradeLevels?.[key];
  const a = (k) => `data-upg-field="${esc(up.id)}:${idx}:${k}"`;
  const body = `
    <div class="mt-2 grid grid-cols-2 gap-2">
      ${field(a('valuePercent'), UPGRADE_EFFECTS[up.effect].valueLabel, lv.valuePercent, { step: 5, max: 500 })}
      ${field(a('requiresBuildingLevel'), 'Building level', lv.requiresBuildingLevel, { min: 1, max: 10 })}
      ${COSTS.map(([k, label]) => field(a(`cost.${k}`), label, lv.cost[k] || 0, { step: 10 })).join('')}
      ${field(a('trainSec'), 'Time (s)', Math.round(lv.trainTicks / 2) / 10, { step: 1, min: 1, max: 600 })}
    </div>
    <div class="mt-2">${iconControlHtml(`upg:${up.id}:${idx}`, lv.icon || '', { label: 'Icon', title: 'Picture of this step (falls back to the upgrade picture)' })}</div>`;
  if (up.mode === 'toggle') return body;
  return `
    <details data-upg-level-fold="${esc(key)}" ${open ? 'open' : ''} class="group rounded-lg border border-slate-800 bg-slate-900/70 p-2">
      <summary class="flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-extrabold text-slate-200">
        <span class="inline-block text-[10px] text-slate-400 transition-transform group-open:rotate-90">▶</span>Level ${idx + 1}
        <span class="ml-auto mono text-[10px] font-bold text-emerald-300">+${lv.valuePercent}%</span>
      </summary>
      ${body}
    </details>`;
}

export function renderUpgradesHtml(bDef, buildingsData, ui = {}) {
  const all = normalizeUpgrades(buildingsData?.upgrades);
  if (!all.length) return '';
  const mine = (Array.isArray(bDef.upgrades) ? bDef.upgrades : []).map((id) => getUpgrade(all, id)).filter(Boolean);
  const free = all.filter((u) => !mine.includes(u));

  return `
    <div class="${BOX}">
      <span class="text-xs font-black text-emerald-300">Upgrades (Global Research)</span>
      <div class="flex items-center gap-1.5">
        <select data-upg-pick class="flex-1 ${INPUT}" ${free.length ? '' : 'disabled'}>
          ${free.map((u) => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('')}
        </select>
        <button type="button" data-upg-add ${free.length ? '' : 'disabled'} class="rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 px-2 py-1 text-xs font-black text-slate-950 cursor-pointer">Add</button>
      </div>
      ${mine
        .map(
          (u) => `
        <details data-upg-fold="${esc(u.id)}" ${ui.openUpgrades?.[u.id] ? 'open' : ''} class="group rounded-lg border border-slate-800 bg-slate-900/90 p-2">
          <summary class="flex cursor-pointer list-none items-center gap-2">
            <span class="inline-block text-[10px] text-slate-400 transition-transform group-open:rotate-90">▶</span>
            <span class="text-xs font-extrabold text-emerald-300">${esc(u.name)}</span>
            <span class="text-[10px] font-bold text-slate-500">${u.mode === 'toggle' ? 'On / Off' : `${u.levels.length} levels`}</span>
            <button type="button" data-upg-del="${esc(u.id)}" title="Remove from this building" class="ml-auto rounded bg-rose-950/80 hover:bg-rose-800 px-1.5 py-0.5 text-[10px] font-bold text-rose-300 cursor-pointer">×</button>
          </summary>
          <div class="mt-2 flex flex-col gap-2">
            <div class="grid grid-cols-2 gap-2">
              <label class="flex flex-col gap-0.5">
                <span class="text-[10px] font-semibold text-slate-400">Type</span>
                <select data-upg-mode="${esc(u.id)}" class="${INPUT}">
                  <option value="levels" ${u.mode === 'levels' ? 'selected' : ''}>Levels</option>
                  <option value="toggle" ${u.mode === 'toggle' ? 'selected' : ''}>On / Off</option>
                </select>
              </label>
              ${u.mode === 'levels' ? field(`data-upg-count="${esc(u.id)}"`, 'Levels', u.levels.length, { min: 1, max: UPGRADE_MAX_LEVELS }) : ''}
            </div>
            ${u.mode === 'levels' ? iconControlHtml(`upg:${u.id}`, u.icon || '', { label: 'Icon', title: 'Picture of this upgrade (used by every level without its own)' }) : ''}
            ${u.levels.map((_, i) => levelHtml(u, i, ui)).join('')}
          </div>
        </details>`
        )
        .join('')}
    </div>`;
}

/** ctx: { getBDef(), getBuildingsData(), ui, save(), saveSoon(), render() } */
export function bindUpgradesPanel(root, ctx) {
  if (!root) return;
  const bDef = () => ctx.getBDef();
  const upgrades = () => {
    const d = ctx.getBuildingsData();
    d.upgrades = normalizeUpgrades(d.upgrades);
    return d.upgrades;
  };
  const byId = (id) => upgrades().find((u) => u.id === id);

  root.querySelector('[data-upg-add]')?.addEventListener('click', () => {
    const b = bDef(); const id = root.querySelector('[data-upg-pick]')?.value;
    if (!b || !id || !byId(id)) return;
    b.upgrades = [...(Array.isArray(b.upgrades) ? b.upgrades : []).filter((x) => x !== id), id];
    ctx.ui.openUpgrades = { ...(ctx.ui.openUpgrades || {}), [id]: true };
    ctx.save(); ctx.render();
  });
  root.querySelectorAll('[data-upg-del]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.preventDefault();
    const b = bDef(); if (!b) return;
    const id = btn.getAttribute('data-upg-del');
    const next = (b.upgrades || []).filter((x) => x !== id);
    if (next.length) b.upgrades = next; else delete b.upgrades;
    ctx.save(); ctx.render();
  }));
  root.querySelectorAll('[data-upg-fold]').forEach((d) => d.addEventListener('toggle', () => {
    ctx.ui.openUpgrades = { ...(ctx.ui.openUpgrades || {}), [d.getAttribute('data-upg-fold')]: d.open };
  }));
  root.querySelectorAll('[data-upg-level-fold]').forEach((d) => d.addEventListener('toggle', () => {
    ctx.ui.openUpgradeLevels = { ...(ctx.ui.openUpgradeLevels || {}), [d.getAttribute('data-upg-level-fold')]: d.open };
  }));
  root.querySelectorAll('[data-upg-mode]').forEach((sel) => sel.addEventListener('change', () => {
    const u = byId(sel.getAttribute('data-upg-mode')); if (!u) return;
    u.mode = sel.value === 'toggle' ? 'toggle' : 'levels';
    if (u.mode === 'toggle') u.levels = u.levels.slice(0, 1);
    ctx.save(); ctx.render();
  }));
  root.querySelectorAll('[data-upg-count]').forEach((inp) => inp.addEventListener('change', () => {
    const u = byId(inp.getAttribute('data-upg-count')); if (!u) return;
    const n = Math.max(1, Math.min(UPGRADE_MAX_LEVELS, Number(inp.value) | 0 || 1));
    while (u.levels.length < n) u.levels.push(newUpgradeLevel(u.levels[u.levels.length - 1]));
    u.levels.length = n;
    ctx.save(); ctx.render();
  }));
  const iconTarget = (key) => {
    const [, id, idx] = String(key).split(':');
    const u = byId(id);
    return key.startsWith('upg:') && u ? (idx === undefined ? u : u.levels[Number(idx)]) : null;
  };
  bindIconControls(root, {
    accept: (key) => String(key).startsWith('upg:'),
    set: (key, url) => { const t = iconTarget(key); if (t) { t.icon = url; ctx.save(); ctx.render(); } },
    clear: (key) => { const t = iconTarget(key); if (t) { delete t.icon; ctx.save(); ctx.render(); } }
  });
  root.querySelectorAll('[data-upg-field]').forEach((inp) => inp.addEventListener('input', () => {
    const [id, idx, key] = inp.getAttribute('data-upg-field').split(':');
    const u = byId(id); const lv = u?.levels[Number(idx)];
    const v = Number(inp.value);
    if (!lv || !Number.isFinite(v)) return;
    if (key.startsWith('cost.')) lv.cost[key.slice(5)] = Math.max(0, v | 0);
    else if (key === 'trainSec') lv.trainTicks = Math.max(20, Math.round(v * 20));
    else if (key === 'requiresBuildingLevel') lv.requiresBuildingLevel = Math.max(1, Math.min(10, v | 0));
    else lv.valuePercent = Math.max(0, v);
    ctx.saveSoon();
  }));
}
