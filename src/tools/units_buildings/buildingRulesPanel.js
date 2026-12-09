/**
 * Units & Buildings Lab — building rules panel (src/tools/units_buildings/buildingRulesPanel.js)
 *
 * Four compact blocks in the building inspector, all plain data on the building (see src/data/buildingRules.js):
 *   Category   — dropdown of the categories in `buildingsData.buildingCategories`, "+" adds one
 *   Requires   — one tab per required building (building + level), "+" adds a tab
 *   Garrison   — "Can enter" -> squads, range bonus, shoot from inside
 *   Abilities  — "+ Add ability" dropdown, one compact block per ability
 */

import {
  ABILITY_TYPES,
  abilityRadius,
  newAbility,
  getBuildingAbilities,
  normalizeRequires,
  normalizeCategories,
  categoryIdFromName,
  getBuildingCategoriesForRace,
  setBuildingCategoriesForRace,
  canGarrison,
  garrisonRangeBonusMeters,
  garrisonCanShoot
} from '../../data/buildingRules.js';
import { getBuildingLevelCount } from '../../data/buildingParts.js';
import { bindUpgradesPanel } from './upgradesPanel.js';
import { iconControlHtml, bindIconControls } from './iconPicker.js';
import { isIconData } from '../../data/iconData.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BOX = 'rounded-xl border border-slate-700 bg-slate-950/75 p-2.5 flex flex-col gap-2';
const INPUT = 'rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 outline-none';

function numField(attr, label, value, f) {
  return `
    <label class="flex flex-col gap-0.5">
      <span class="text-[10px] font-semibold text-slate-400 truncate">${esc(label)}</span>
      <input type="number" ${attr} value="${value}" step="${f.step ?? 1}" min="${f.min ?? 0}" max="${f.max ?? 99999}" class="w-full ${INPUT} mono" />
    </label>`;
}

function abilityRow(attr, label, value, f) {
  return `
    <label class="flex items-center justify-between gap-3">
      <span class="flex flex-col min-w-0">
        <span class="text-[11px] font-bold text-slate-200">${esc(label)}</span>
        ${f.hint ? `<span class="text-[10px] leading-snug text-slate-500">${esc(f.hint)}</span>` : ''}
      </span>
      <input type="number" ${attr} value="${value}" step="${f.step ?? 1}" min="${f.min ?? 0}" max="${f.max ?? 99999}" class="w-20 shrink-0 ${INPUT} mono" />
    </label>`;
}

export function renderBuildingRulesHtml(bDef, buildingId, buildingsData, ui = {}) {
  const defs = buildingsData?.buildings || {};
  const scopeRace = bDef?.race && bDef.race !== 'shared' ? bDef.race : ui.raceId || null;
  const catRace = ui.raceId || (bDef?.race && bDef.race !== 'shared' ? bDef.race : null);
  const categories = getBuildingCategoriesForRace(buildingsData, catRace);
  const requires = normalizeRequires(bDef.requires);
  const reqIdx = Math.min(Math.max(0, ui.reqIdx | 0), Math.max(0, requires.length - 1));
  const others = Object.values(defs).filter(
    (d) => d && d.id !== buildingId && (!scopeRace || !d.race || d.race === 'shared' || d.race === scopeRace)
  );
  const abilities = getBuildingAbilities(bDef);
  const freeTypes = Object.keys(ABILITY_TYPES).filter((t) => !abilities.some((a) => a.type === t));
  const enter = canGarrison(bDef);

  const categoryHtml = `
    <div class="${BOX}">
      <div class="flex items-center gap-1.5">
        <span class="text-xs font-black text-amber-300 w-20">Category</span>
        <select data-rule-category class="flex-1 ${INPUT}">
          <option value="">—</option>
          ${categories.map((c) => `<option value="${esc(c.id)}" ${bDef.category === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <button type="button" data-rule-cat-add title="New category" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-xs font-black text-slate-950 cursor-pointer">+</button>
        ${bDef.category && categories.some((c) => c.id === bDef.category) ? `<button type="button" data-rule-cat-del title="Delete this category" class="rounded bg-rose-950/80 hover:bg-rose-800 px-2 py-1 text-xs font-bold text-rose-300 cursor-pointer">×</button>` : ''}
      </div>
      ${
        ui.addingCategory
          ? `<div data-rule-cat-add-row class="flex items-center gap-1.5 pl-[86px]">
              <input type="text" data-rule-cat-input placeholder="Category name..." class="flex-1 ${INPUT}" />
              <button type="button" data-rule-cat-confirm class="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-[11px] font-black text-slate-950 cursor-pointer">Add</button>
              <button type="button" data-rule-cat-cancel class="rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 px-2 py-1 text-[11px] font-bold text-slate-300 cursor-pointer">Cancel</button>
            </div>`
          : ''
      }
      <div class="flex items-center gap-1.5">
        <span class="text-xs font-black text-amber-300 w-20">Icon</span>
        ${iconControlHtml('building', isIconData(bDef.icon) ? bDef.icon : '', { label: 'Upload', capture: true, title: 'This building\'s picture in the build menu (round)' })}
      </div>
    </div>`;

  const req = requires[reqIdx];
  const reqDef = req ? defs[req.building] : null;
  const requiresHtml = `
    <div class="${BOX}">
      <div class="flex items-center gap-1 flex-wrap">
        <span class="text-xs font-black text-amber-300 w-20">Requires</span>
        ${requires.map((r, i) => `<button type="button" data-rule-req-tab="${i}" class="rounded-md border px-2 py-0.5 text-[11px] font-bold cursor-pointer ${i === reqIdx ? 'border-amber-400 bg-amber-500/20 text-amber-200' : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'}">${esc(defs[r.building]?.name || r.building)} ${r.level}</button>`).join('')}
        <button type="button" data-rule-req-add title="Add required building" class="rounded-md bg-emerald-600 hover:bg-emerald-500 px-2 py-0.5 text-[11px] font-black text-slate-950 cursor-pointer">+</button>
      </div>
      ${
        req
          ? `<div class="flex items-center gap-1.5">
              <select data-rule-req-building class="flex-1 ${INPUT}">
                ${others.map((d) => `<option value="${esc(d.id)}" ${d.id === req.building ? 'selected' : ''}>${esc(d.name || d.id)}</option>`).join('')}
                ${reqDef && !others.some((d) => d.id === req.building) ? `<option value="${esc(req.building)}" selected>${esc(req.building)}</option>` : ''}
              </select>
              <select data-rule-req-level class="w-20 ${INPUT}">
                ${Array.from({ length: getBuildingLevelCount(reqDef || {}) }, (_, i) => `<option value="${i + 1}" ${req.level === i + 1 ? 'selected' : ''}>Lv ${i + 1}</option>`).join('')}
              </select>
              <button type="button" data-rule-req-del title="Remove" class="rounded bg-rose-950/80 hover:bg-rose-800 px-2 py-1 text-xs font-bold text-rose-300 cursor-pointer">×</button>
            </div>`
          : ''
      }
    </div>`;

  const garrisonHtml = `<!--Garrison-->
    <div class="${BOX}">
      <label class="flex items-center gap-2 text-xs font-black text-amber-300 cursor-pointer">
        <input type="checkbox" data-rule-can-enter ${enter ? 'checked' : ''} class="accent-amber-400" />
        <span>Can enter</span>
      </label>
      ${
        enter
          ? `<div class="grid grid-cols-3 gap-2 items-end">
              ${numField('data-bld-field="maxGarrison"', 'Squads', bDef.maxGarrison | 0, { min: 1, max: 6 })}
              ${numField('data-bld-field="garrisonRangeBonusMeters"', 'Range bonus (m)', garrisonRangeBonusMeters(bDef), { min: 0, max: 40 })}
              <label class="flex items-center gap-1.5 pb-1.5 text-[11px] font-bold text-slate-300 cursor-pointer">
                <input type="checkbox" data-bld-bool="garrisonCanShoot" ${garrisonCanShoot(bDef) ? 'checked' : ''} class="accent-amber-400" />
                <span>Shoot from inside</span>
              </label>
            </div>`
          : ''
      }
    </div>`;

  const abilitiesHtml = `
    <div class="${BOX}">
      <div class="flex items-center gap-1.5">
        <span class="text-xs font-black text-amber-300 w-20">Abilities</span>
        <select data-rule-ability-add class="flex-1 ${INPUT}" ${freeTypes.length ? '' : 'disabled'}>
          <option value="">+ Add ability</option>
          ${freeTypes.map((t) => `<option value="${t}">${esc(ABILITY_TYPES[t].label)}</option>`).join('')}
        </select>
      </div>
      ${abilities.length
        ? `<label class="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/90 px-2 py-1.5">
            <span class="flex flex-col min-w-0">
              <span class="text-[11px] font-bold text-slate-200">Range (m)</span>
              <span class="text-[10px] leading-snug text-slate-500">One range for all the abilities of this building.</span>
            </span>
            <input type="number" data-bld-field="abilityRadiusMeters" value="${abilityRadius(bDef)}" step="1" min="5" max="80" class="w-20 shrink-0 ${INPUT} mono" />
          </label>`
        : ''}
      ${abilities
        .map(
          (a) => `
        <details data-rule-ability-fold="${a.type}" ${ui.openAbilities?.[a.type] ? 'open' : ''} class="group rounded-lg border border-slate-800 bg-slate-900/90 p-2">
          <summary class="flex cursor-pointer list-none items-center justify-between gap-2">
            <span class="flex items-center gap-1.5 text-xs font-extrabold text-emerald-300">
              <span class="inline-block text-[10px] text-slate-400 transition-transform group-open:rotate-90">▶</span>${esc(ABILITY_TYPES[a.type].label)}
            </span>
            <button type="button" data-rule-ability-del="${a.type}" title="Remove" class="rounded bg-rose-950/80 hover:bg-rose-800 px-1.5 py-0.5 text-[10px] font-bold text-rose-300 cursor-pointer">×</button>
          </summary>
          <div class="mt-2 flex flex-col gap-2">
            ${ABILITY_TYPES[a.type].fields.map((f) => abilityRow(`data-rule-ability-field="${a.type}:${f.key}"`, f.label, Number.isFinite(Number(a[f.key])) ? a[f.key] : f.def, f)).join('')}
          </div>
        </details>`
        )
        .join('')}
    </div>`;

  return `${categoryHtml}${requiresHtml}${garrisonHtml}${abilitiesHtml}`;
}

export function renderBuildingCategoryAndRequiresHtml(bDef, buildingId, buildingsData, ui = {}) {
  const full = renderBuildingRulesHtml(bDef, buildingId, buildingsData, ui);
  const idx = full.indexOf('<!--Garrison-->');
  return idx >= 0 ? full.slice(0, idx) : full;
}

export function renderGarrisonBlockHtml(bDef) {
  const enterOn = canGarrison(bDef);
  return `
    <div class="flex flex-col gap-2">
      <label class="flex items-center justify-between gap-2 cursor-pointer">
        <span class="text-[11px] font-bold text-slate-200">Units can enter building</span>
        <input type="checkbox" data-rule-can-enter ${enterOn ? 'checked' : ''} class="accent-amber-400" />
      </label>
      ${enterOn
        ? `<div class="grid grid-cols-3 gap-2 pt-1 border-t border-slate-800/70">
            ${numField('data-bld-field="maxGarrison"', 'Squads', bDef.maxGarrison | 0, { min: 1, max: 6 })}
            ${numField('data-bld-field="garrisonRangeBonusMeters"', 'Range bonus (m)', garrisonRangeBonusMeters(bDef), { min: 0, max: 40 })}
            <label class="flex flex-col gap-0.5 justify-end pb-1 cursor-pointer">
              <input type="checkbox" data-bld-bool="garrisonCanShoot" ${garrisonCanShoot(bDef) ? 'checked' : ''} class="accent-amber-400" />
              <span class="text-[10px] font-bold text-slate-300">Can shoot</span>
            </label>
          </div>`
        : ''}
    </div>`;
}

export function renderEnvironmentAbilitiesHtml(bDef, ui = {}) {
  const abilities = getBuildingAbilities(bDef);
  const usedTypes = new Set(abilities.map((a) => a.type));
  const availTypes = Object.keys(ABILITY_TYPES).filter((t) => !usedTypes.has(t));
  const openMap = ui.openAbilities || {};
  return `
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] font-semibold text-slate-400">Add environment effect</span>
        ${availTypes.length
          ? `<select data-rule-ability-add class="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] font-bold text-emerald-300 cursor-pointer">
              <option value="">+ Add Ability…</option>
              ${availTypes.map((t) => `<option value="${t}">${esc(ABILITY_TYPES[t].label)}</option>`).join('')}
            </select>`
          : '<span class="text-[10px] text-slate-500">All added</span>'}
      </div>
      ${abilities.length === 0 ? '<span class="text-[10px] text-slate-500">No environment abilities yet.</span>' : ''}
      ${abilities
        .map((a) => `<details data-rule-ability-fold="${a.type}" ${openMap[a.type] ? 'open' : ''} class="rounded-lg border border-slate-800 bg-slate-900/80 p-2">
          <summary class="flex items-center justify-between gap-2 cursor-pointer select-none">
            <span class="text-xs font-extrabold text-amber-200">${esc(ABILITY_TYPES[a.type].label)}</span>
            <button type="button" data-rule-ability-del="${a.type}" class="rounded bg-rose-950/80 hover:bg-rose-800 px-1.5 py-0.5 text-[10px] font-bold text-rose-200 cursor-pointer">×</button>
          </summary>
          <div class="mt-2 flex flex-col gap-2">
            ${ABILITY_TYPES[a.type].fields.map((f) => abilityRow(`data-rule-ability-field="${a.type}:${f.key}"`, f.label, Number.isFinite(Number(a[f.key])) ? a[f.key] : f.def, f)).join('')}
          </div>
        </details>`)
        .join('')}
    </div>`;
}

/**
 * ctx: { getBDef(), getBuildingsData(), getBuildingId(), ui, save(), saveSoon(), render(), previewChanged() }
 */
export function bindBuildingRulesPanel(root, ctx) {
  if (!root) return;
  const bDef = () => ctx.getBDef();
  const data = () => ctx.getBuildingsData();
  bindUpgradesPanel(root, ctx);

  const resolveCatRace = (b) => ctx.ui?.raceId || (b?.race && b.race !== 'shared' ? b.race : null);

  root.querySelector('[data-rule-category]')?.addEventListener('change', (e) => {
    const b = bDef(); if (!b) return;
    if (e.target.value) b.category = e.target.value; else delete b.category;
    ctx.save(); ctx.render();
  });
  root.querySelector('[data-rule-cat-add]')?.addEventListener('click', () => {
    ctx.ui.addingCategory = !ctx.ui.addingCategory;
    ctx.render();
    if (ctx.ui.addingCategory) {
      queueMicrotask(() => root.querySelector('[data-rule-cat-input]')?.focus?.());
    }
  });
  const commitNewCategory = () => {
    const inp = root.querySelector('[data-rule-cat-input]');
    const name = String(inp?.value || '').trim();
    const b = bDef();
    if (!name || !b) {
      ctx.ui.addingCategory = false;
      ctx.render();
      return;
    }
    const d = data();
    const catRace = resolveCatRace(b);
    const list = getBuildingCategoriesForRace(d, catRace);
    const id = categoryIdFromName(name, list);
    list.push({ id, name });
    setBuildingCategoriesForRace(d, catRace, list);
    b.category = id;
    ctx.ui.addingCategory = false;
    ctx.save(); ctx.render();
  };
  root.querySelector('[data-rule-cat-confirm]')?.addEventListener('click', commitNewCategory);
  root.querySelector('[data-rule-cat-cancel]')?.addEventListener('click', () => {
    ctx.ui.addingCategory = false;
    ctx.render();
  });
  root.querySelector('[data-rule-cat-input]')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitNewCategory();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ctx.ui.addingCategory = false;
      ctx.render();
    }
  });
  bindIconControls(root, {
    accept: (key) => key === 'building',
    set: (key, url) => { const b = bDef(); if (key === 'building' && b) { b.icon = url; ctx.save(); ctx.render(); } },
    clear: (key) => { const b = bDef(); if (key === 'building' && b) { delete b.icon; ctx.save(); ctx.render(); } },
    capture: (key) => (key === 'building' ? ctx.captureBuildingIcon?.() : null)
  });

  root.querySelector('[data-rule-cat-del]')?.addEventListener('click', () => {
    const b = bDef(); const d = data();
    if (!b?.category) return;
    const id = b.category;
    const catRace = resolveCatRace(b);
    const nextList = getBuildingCategoriesForRace(d, catRace).filter((c) => c.id !== id);
    setBuildingCategoriesForRace(d, catRace, nextList);
    for (const x of Object.values(d.buildings || {})) {
      if (!x || x.category !== id) continue;
      if (!catRace || !x.race || x.race === 'shared' || x.race === catRace) {
        delete x.category;
      }
    }
    ctx.save(); ctx.render();
  });

  // Requirements (tabs)
  const withReq = (fn) => {
    const b = bDef(); if (!b) return;
    const list = normalizeRequires(b.requires);
    fn(list, b);
    if (list.length) b.requires = list; else delete b.requires;
    ctx.save(); ctx.render();
  };
  root.querySelectorAll('[data-rule-req-tab]').forEach((btn) => btn.addEventListener('click', () => {
    ctx.ui.reqIdx = Number(btn.getAttribute('data-rule-req-tab')) | 0;
    ctx.render();
  }));
  root.querySelector('[data-rule-req-add]')?.addEventListener('click', () => withReq((list, b) => {
    const self = ctx.getBuildingId();
    const scopeRace = b?.race && b.race !== 'shared' ? b.race : ctx.ui?.raceId || null;
    const first = Object.values(data().buildings || {}).find(
      (d) =>
        d &&
        d.id !== self &&
        (!scopeRace || !d.race || d.race === 'shared' || d.race === scopeRace) &&
        !list.some((r) => r.building === d.id)
    );
    if (!first) return;
    list.push({ building: first.id, level: 1 });
    ctx.ui.reqIdx = list.length - 1;
  }));
  root.querySelector('[data-rule-req-building]')?.addEventListener('change', (e) => withReq((list) => {
    const r = list[ctx.ui.reqIdx | 0]; if (!r) return;
    r.building = e.target.value;
    r.level = Math.min(r.level, getBuildingLevelCount(data().buildings?.[r.building] || {}));
  }));
  root.querySelector('[data-rule-req-level]')?.addEventListener('change', (e) => withReq((list) => {
    const r = list[ctx.ui.reqIdx | 0]; if (r) r.level = Number(e.target.value) || 1;
  }));
  root.querySelector('[data-rule-req-del]')?.addEventListener('click', () => withReq((list) => {
    list.splice(ctx.ui.reqIdx | 0, 1);
    ctx.ui.reqIdx = Math.max(0, (ctx.ui.reqIdx | 0) - 1);
  }));

  // Garrison
  root.querySelector('[data-rule-can-enter]')?.addEventListener('change', (e) => {
    const b = bDef(); if (!b) return;
    b.maxGarrison = e.target.checked ? 2 : 0;
    ctx.save(); ctx.render(); ctx.previewChanged?.();
  });

  // Abilities
  root.querySelector('[data-rule-ability-add]')?.addEventListener('change', (e) => {
    const b = bDef(); const type = e.target.value;
    if (!b || !type) return;
    const a = newAbility(type); if (!a) return;
    b.abilities = [...getBuildingAbilities(b), a];
    ctx.ui.openAbilities = { ...(ctx.ui.openAbilities || {}), [type]: true };
    ctx.save(); ctx.render();
  });
  root.querySelectorAll('[data-rule-ability-del]').forEach((btn) => btn.addEventListener('click', () => {
    const b = bDef(); if (!b) return;
    const type = btn.getAttribute('data-rule-ability-del');
    const next = getBuildingAbilities(b).filter((a) => a.type !== type);
    if (next.length) b.abilities = next; else { delete b.abilities; delete b.abilityRadiusMeters; }
    ctx.save(); ctx.render();
  }));
  root.querySelectorAll('[data-rule-ability-fold]').forEach((d) => d.addEventListener('toggle', () => {
    ctx.ui.openAbilities = { ...(ctx.ui.openAbilities || {}), [d.getAttribute('data-rule-ability-fold')]: d.open };
  }));
  root.querySelectorAll('[data-rule-ability-field]').forEach((inp) => inp.addEventListener('input', () => {
    const b = bDef(); if (!b) return;
    const [type, key] = inp.getAttribute('data-rule-ability-field').split(':');
    const v = Number(inp.value);
    const a = getBuildingAbilities(b).find((x) => x.type === type);
    if (!a || !Number.isFinite(v)) return;
    a[key] = v;
    ctx.saveSoon();
  }));
}
