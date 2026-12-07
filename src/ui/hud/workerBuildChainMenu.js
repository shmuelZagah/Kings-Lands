/**
 * Kings Lands — Worker build menu & tooltip (src/ui/hud/workerBuildChainMenu.js)
 *
 * One circle per building category (categories + each building's `category` come from the lab, see data/buildingRules.js).
 * Click a circle -> its buildings fan out to the left with an animation; click a building to place it.
 * Also offers a Linear Structures category (fences, walls, bridges) configured in linearStructures.json.
 */

import { BUILDING_SVG_ICONS } from './hudIcons.js';
import { dataRegistry } from '../../data/dataRegistry.js';
import { groupBuildingsByCategory } from '../../data/buildingRules.js';
import { resolvePieceCostAndTime } from '../../data/linearStructureRules.js';
import { canBuildWithTraits, canBeBaseOf } from '../../data/slotRules.js';
import { isIconData } from '../../data/iconData.js';

const CIRCLE = 'relative z-10 w-9 h-9 rounded-full border-2 flex items-center justify-center overflow-hidden transition select-none';
const FILL_IMG = (src) => `<img src="${src}" alt="" draggable="false" class="pointer-events-none absolute inset-0 h-full w-full object-cover" />`;
const FAN_MS = 180;
const LINEAR_GROUP_ID = '__linear_structures__';

export class WorkerBuildChainMenu {
  constructor({
    buildingDefs,
    linearStructureDefs,
    canAffordBuildingFn,
    canAffordLinearStructureFn,
    unmetRequirementsFn,
    getEconomyFn,
    onSelectBuildingType,
    onSelectLinearStructure
  }) {
    this.getEconomy = getEconomyFn || (() => null);
    this.buildingDefs = buildingDefs;
    this.linearStructureDefs = linearStructureDefs || dataRegistry.getLinearStructures()?.types || {};
    this.canAffordBuilding = canAffordBuildingFn;
    this.canAffordLinearStructure = canAffordLinearStructureFn || (() => true);
    this.unmetRequirements = unmetRequirementsFn || (() => []);
    this.onSelectBuildingType = onSelectBuildingType;
    this.onSelectLinearStructure = onSelectLinearStructure;

    this.chainButtons = new Map();   // building id -> option button
    this.linearButtons = new Map();  // linear structure id -> option button
    this.groupEls = new Map();       // group id -> { circle, fan, ids }
    this.openGroupId = null;
    this._isVisible = true;
    /** Build traits of each selected builder company; a thing is offered when at least one of them can build it. */
    this._builderTraitSets = null;
    this._builderSig = '';
    this._buildDom();
  }

  _icon(key) {
    return BUILDING_SVG_ICONS[key] || BUILDING_SVG_ICONS.house;
  }

  /** `traitSets`: array of trait-id arrays, one per selected builder company (null = no filtering). */
  setBuilderTraits(traitSets) {
    const sets = Array.isArray(traitSets) ? traitSets : null;
    const sig = sets ? sets.map((t) => [...t].sort().join('+')).sort().join('|') : '*';
    if (sig === this._builderSig) return;
    this._builderSig = sig;
    this._builderTraitSets = sets;
    const wasVisible = !this.chainRootEl?.classList.contains('hidden');
    this._buildDom();
    if (!wasVisible) this.setVisible(false);
  }

  _canSelectedBuild(requirements) {
    if (!this._builderTraitSets) return true;
    return this._builderTraitSets.some((traits) => canBuildWithTraits(traits, requirements));
  }

  updateDefs(buildingDefs, linearStructureDefs) {
    this.buildingDefs = buildingDefs || this.buildingDefs;
    this.linearStructureDefs = linearStructureDefs || dataRegistry.getLinearStructures()?.types || {};
    const wasVisible = !this.chainRootEl?.classList.contains('hidden');
    this._buildDom();
    if (!wasVisible) {
      this.setVisible(false);
    }
  }

  _buildDom() {
    document.getElementById('phase5-worker-building-chain')?.remove();
    document.getElementById('phase5-worker-building-tooltip')?.remove();
    if (this._onDocDown) {
      document.removeEventListener('mousedown', this._onDocDown, true);
    }

    this.chainButtons.clear();
    this.linearButtons.clear();
    this.groupEls.clear();
    this.openGroupId = null;

    this.chainRootEl = document.createElement('div');
    this.chainRootEl.id = 'phase5-worker-building-chain';
    this.chainRootEl.className =
      'pointer-events-auto fixed right-3 top-3 bottom-[236px] z-30 flex flex-col items-center justify-center select-none';

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.id = 'phase5-worker-building-tooltip';
    this.tooltipEl.className =
      'pointer-events-none fixed top-1/3 -translate-y-1/2 z-40 hidden w-64 rounded-xl border border-amber-400/70 bg-slate-950/95 p-3 text-left shadow-2xl backdrop-blur-md';
    document.body.appendChild(this.tooltipEl);

    const categories = dataRegistry.getBuildings().buildingCategories || [];
    const groups = groupBuildingsByCategory(
      this.buildingDefs,
      categories,
      (_id, def) => !def.structurePiece && this._canSelectedBuild(def.buildRequirements)
    );
    const hasCategories = groups.some((g) => g.id !== '');

    const wrapper = document.createElement('div');
    wrapper.className =
      'pointer-events-auto relative flex flex-col items-center justify-between gap-1 rounded-full border border-amber-500/40 bg-slate-950/85 py-2 px-1.5 shadow-2xl backdrop-blur-md';
    const line = document.createElement('div');
    line.className =
      'pointer-events-none absolute top-4 bottom-4 left-1/2 -translate-x-1/2 w-[2px] bg-gradient-to-b from-amber-500/80 via-teal-400/90 to-amber-400/90 shadow-[0_0_8px_rgba(45,212,191,0.75)]';
    wrapper.appendChild(line);

    for (const g of groups) {
      if (!hasCategories || g.id === '') {
        for (const id of g.buildingIds) wrapper.appendChild(this._makeOption(id));
      } else {
        wrapper.appendChild(this._makeGroup(g));
      }
    }

    const linearList = Object.values(this.linearStructureDefs || {}).filter(
      (st) => st && st.id && this._canSelectedBuild(st.buildRequirements)
    );
    if (linearList.length > 0) {
      wrapper.appendChild(this._makeLinearGroup(linearList));
    }

    this.chainRootEl.appendChild(wrapper);
    document.body.appendChild(this.chainRootEl);

    this._onDocDown = (e) => {
      if (this.openGroupId !== null && !this.chainRootEl.contains(e.target)) this._closeGroup();
    };
    document.addEventListener('mousedown', this._onDocDown, true);
    this.refreshStyles(null, null);
  }

  _makeGroup(g) {
    const holder = document.createElement('div');
    holder.className = 'relative z-10';

    const circle = document.createElement('button');
    circle.type = 'button';
    circle.dataset.buildingCategory = g.id;
    circle.className = `${CIRCLE} border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer`;
    circle.innerHTML = g.icon
      ? FILL_IMG(g.icon)
      : this._icon(g.buildingIds[0]);
    circle.addEventListener('mousedown', (e) => e.stopPropagation());
    circle.addEventListener('mouseenter', () => { if (g.name) this._showText(circle, g.name); });
    circle.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    circle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._toggleGroup(g.id);
    });

    const fan = document.createElement('div');
    fan.className = 'absolute right-full top-1/2 -translate-y-1/2 mr-2 flex flex-row-reverse items-center gap-1.5 rounded-full border border-amber-500/40 bg-slate-950/90 px-1.5 py-1 shadow-2xl backdrop-blur-md';
    fan.style.pointerEvents = 'none';
    fan.style.opacity = '0';
    fan.style.transformOrigin = 'right center';
    fan.style.transform = 'translateY(-50%) scaleX(0.3)';
    fan.style.transition = `opacity ${FAN_MS}ms ease, transform ${FAN_MS}ms ease`;
    g.buildingIds.forEach((id, i) => {
      const opt = this._makeOption(id);
      opt.style.transition = `opacity ${FAN_MS}ms ease ${i * 35}ms, transform ${FAN_MS}ms ease ${i * 35}ms`;
      opt.style.opacity = '0';
      opt.style.transform = 'translateX(14px) scale(0.5)';
      fan.appendChild(opt);
    });

    holder.appendChild(circle);
    holder.appendChild(fan);
    this.groupEls.set(g.id, { circle, fan, ids: g.buildingIds, linearIds: [] });
    return holder;
  }

  _makeLinearGroup(linearList) {
    const holder = document.createElement('div');
    holder.className = 'relative z-10';

    const circle = document.createElement('button');
    circle.type = 'button';
    circle.dataset.buildingCategory = LINEAR_GROUP_ID;
    circle.className = `${CIRCLE} border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer`;
    circle.innerHTML = this._icon('wall_segment');
    circle.addEventListener('mousedown', (e) => e.stopPropagation());
    circle.addEventListener('mouseenter', () => this._showText(circle, 'Linear Structures'));
    circle.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    circle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._toggleGroup(LINEAR_GROUP_ID);
    });

    const fan = document.createElement('div');
    fan.className = 'absolute right-full top-1/2 -translate-y-1/2 mr-2 flex flex-row-reverse items-center gap-1.5 rounded-full border border-amber-500/40 bg-slate-950/90 px-1.5 py-1 shadow-2xl backdrop-blur-md';
    fan.style.pointerEvents = 'none';
    fan.style.opacity = '0';
    fan.style.transformOrigin = 'right center';
    fan.style.transform = 'translateY(-50%) scaleX(0.3)';
    fan.style.transition = `opacity ${FAN_MS}ms ease, transform ${FAN_MS}ms ease`;

    const linearIds = [];
    linearList.forEach((st, i) => {
      const opt = this._makeLinearOption(st);
      opt.style.transition = `opacity ${FAN_MS}ms ease ${i * 35}ms, transform ${FAN_MS}ms ease ${i * 35}ms`;
      opt.style.opacity = '0';
      opt.style.transform = 'translateX(14px) scale(0.5)';
      fan.appendChild(opt);
      linearIds.push(st.id);
    });

    holder.appendChild(circle);
    holder.appendChild(fan);
    this.groupEls.set(LINEAR_GROUP_ID, { circle, fan, ids: [], linearIds });
    return holder;
  }

  _makeOption(key) {
    const def = this.buildingDefs[key];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.buildingType = key;
    btn.className = `${CIRCLE} border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer`;
    btn.innerHTML = isIconData(def.icon) ? FILL_IMG(def.icon) : this._icon(key);
    btn.addEventListener('mouseenter', () => this._showBuildingTooltip(btn, def));
    btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.canAffordBuilding(def) || this.unmetRequirements(def).length) return;
      this._closeGroup();
      this.tooltipEl.classList.add('hidden');
      this.onSelectBuildingType?.(key);
    });
    this.chainButtons.set(key, btn);
    return btn;
  }

  _linearUnmetReqs(structDef, segDef) {
    if (structDef?.requires?.length) return this.unmetRequirements(structDef);
    if (segDef?.requires?.length) return this.unmetRequirements(segDef);
    return [];
  }

  _makeLinearOption(structDef) {
    const segDef = this.buildingDefs[structDef.segmentBuildingId];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.linearStructure = structDef.id;
    btn.className = `${CIRCLE} border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer`;
    btn.innerHTML = isIconData(segDef?.icon)
      ? FILL_IMG(segDef.icon)
      : this._icon(structDef.segmentBuildingId);
    btn.addEventListener('mouseenter', () => this._showLinearTooltip(btn, structDef, segDef));
    btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    btn.addEventListener('mousedown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.canAffordLinearStructure(structDef) || this._linearUnmetReqs(structDef, segDef).length) return;
      this._closeGroup();
      this.tooltipEl.classList.add('hidden');
      this.onSelectLinearStructure?.(structDef.id);
    });
    this.linearButtons.set(structDef.id, btn);
    return btn;
  }

  _toggleGroup(id) {
    if (this.openGroupId === id) this._closeGroup();
    else this._openGroup(id);
  }

  _openGroup(id) {
    this._closeGroup();
    const g = this.groupEls.get(id);
    if (!g) return;
    this.openGroupId = id;
    g.fan.style.pointerEvents = 'auto';
    g.fan.style.opacity = '1';
    g.fan.style.transform = 'translateY(-50%) scaleX(1)';
    for (const opt of g.fan.children) { opt.style.opacity = '1'; opt.style.transform = 'translateX(0) scale(1)'; }
    this.tooltipEl.classList.add('hidden');
  }

  _closeGroup() {
    const g = this.groupEls.get(this.openGroupId);
    this.openGroupId = null;
    if (!g) return;
    g.fan.style.pointerEvents = 'none';
    g.fan.style.opacity = '0';
    g.fan.style.transform = 'translateY(-50%) scaleX(0.3)';
    for (const opt of g.fan.children) { opt.style.opacity = '0'; opt.style.transform = 'translateX(14px) scale(0.5)'; }
  }

  _placeTooltip(anchor) {
    const rect = anchor.getBoundingClientRect();
    this.tooltipEl.style.top = `${Math.round(rect.top + rect.height * 0.5)}px`;
    this.tooltipEl.style.right = `${Math.round(window.innerWidth - rect.left + 10)}px`;
  }

  _showText(anchor, text) {
    this._placeTooltip(anchor);
    this.tooltipEl.innerHTML = `<div class="text-xs font-extrabold uppercase tracking-wider text-amber-300">${text}</div>`;
    this.tooltipEl.classList.remove('hidden');
  }

  _showBuildingTooltip(anchor, def) {
    const c = def.cost || {};
    const eco = this.getEconomy() || {};
    const costParts = [['coins', 'Coins'], ['wood', 'Wood'], ['stone', 'Stone'], ['iron', 'Iron']]
      .filter(([k]) => (c[k] | 0) > 0)
      .map(([k, label]) => `<span class="${(eco[k] ?? 0) >= c[k] ? 'text-teal-300' : 'text-rose-400'}">${c[k]} ${label}</span>`);
    const buildSec = Math.round((def.buildTimeTicks || 900) / 20);
    const missing = this.unmetRequirements(def)
      .map((r) => `${this.buildingDefs[r.building]?.name || r.building} Lv ${r.level}`)
      .join(', ');

    this._placeTooltip(anchor);
    this.tooltipEl.innerHTML = `
      <div class="text-xs font-extrabold uppercase tracking-wider text-amber-300">${def.name}</div>
      <div class="text-[10.5px] font-semibold mono mt-0.5">${[...costParts, `<span class="text-teal-300">⏱ ${buildSec}s</span>`].join('<span class="text-slate-500"> • </span>')}</div>
      ${missing ? `<div class="text-[10.5px] font-bold text-rose-400 mt-0.5">Needs: ${missing}</div>` : ''}
      <div class="text-[10.5px] text-slate-200 mt-1 leading-snug">${def.description || ''}</div>
    `;
    this.tooltipEl.classList.remove('hidden');
  }

  _showLinearTooltip(anchor, structDef, segDef) {
    const { cost, buildTimeTicks } = resolvePieceCostAndTime(structDef, segDef);
    const eco = this.getEconomy() || {};
    const costParts = [['coins', 'Coins'], ['wood', 'Wood'], ['stone', 'Stone'], ['iron', 'Iron']]
      .filter(([k]) => (cost[k] | 0) > 0)
      .map(([k, label]) => `<span class="${(eco[k] ?? 0) >= cost[k] ? 'text-teal-300' : 'text-rose-400'}">${cost[k]} ${label}</span>`);
    const buildSec = Math.round(buildTimeTicks / 20);
    const modeLabel = structDef.mode === 'single'
      ? (structDef.stretchToFit ? `Single Stretch (max ${structDef.maxLength || structDef.anchors?.maxSpan || 50}m)` : 'Single Span')
      : `Drag Stretch (anchor every ${structDef.anchors?.maxSpan || 25}m)`;
    const baseNames = Object.values(this.buildingDefs || {})
      .filter((b) => canBeBaseOf(b, structDef.id))
      .map((b) => b.name || b.id)
      .join(', ') || 'none';

    const missing = this._linearUnmetReqs(structDef, segDef)
      .map((r) => `${this.buildingDefs[r.building]?.name || r.building} Lv ${r.level}`)
      .join(', ');

    this._placeTooltip(anchor);
    this.tooltipEl.innerHTML = `
      <div class="text-xs font-extrabold uppercase tracking-wider text-amber-300">${structDef.label || structDef.id}</div>
      <div class="text-[10px] font-bold text-sky-300 mt-0.5">${modeLabel}</div>
      <div class="text-[10.5px] font-semibold mono mt-0.5">${[...costParts, `<span class="text-teal-300">⏱ ${buildSec}s / piece</span>`].join('<span class="text-slate-500"> • </span>')}</div>
      ${missing ? `<div class="text-[10.5px] font-bold text-rose-400 mt-0.5">Needs: ${missing}</div>` : ''}
      <div class="text-[10px] text-slate-300 mt-1">Built from: <span class="text-amber-200">${baseNames}</span></div>
      <div class="text-[10px] text-slate-400 mt-0.5">Drag from anchor to destination to build.</div>
    `;
    this.tooltipEl.classList.remove('hidden');
  }

  setVisible(visible) {
    this._isVisible = Boolean(visible);
    if (visible) {
      this.chainRootEl.classList.remove('hidden');
    } else {
      this._closeGroup();
      this.chainRootEl.classList.add('hidden');
      this.tooltipEl.classList.add('hidden');
    }
  }

  refreshStyles(activePlacementType, activeLinearStructureId = null) {
    for (const [key, btn] of this.chainButtons.entries()) {
      const def = this.buildingDefs[key];
      const usable = this.canAffordBuilding(def) && !this.unmetRequirements(def).length;
      const isSelected = !activeLinearStructureId && key === activePlacementType;
      const state = !usable
        ? 'border-slate-700 bg-slate-900/75 opacity-40 grayscale shadow-inner cursor-not-allowed'
        : isSelected
          ? 'border-teal-300 bg-teal-500/30 scale-110 shadow-[0_0_14px_rgba(45,212,191,0.65)] cursor-pointer'
          : 'border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer';
      const cls = `${CIRCLE} ${state}`;
      if (btn.className !== cls) btn.className = cls;
      btn.setAttribute('aria-disabled', usable ? 'false' : 'true');
      btn.dataset.unavailable = usable ? 'false' : 'true';
    }

    for (const [id, btn] of this.linearButtons.entries()) {
      const st = this.linearStructureDefs[id];
      const segDef = this.buildingDefs[st?.segmentBuildingId];
      const usable = this.canAffordLinearStructure(st) && !this._linearUnmetReqs(st, segDef).length;
      const isSelected = id === activeLinearStructureId;
      const state = !usable
        ? 'border-slate-700 bg-slate-900/75 opacity-40 grayscale shadow-inner cursor-not-allowed'
        : isSelected
          ? 'border-teal-300 bg-teal-500/30 scale-110 shadow-[0_0_14px_rgba(45,212,191,0.65)] cursor-pointer'
          : 'border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg cursor-pointer';
      const cls = `${CIRCLE} ${state}`;
      if (btn.className !== cls) btn.className = cls;
      btn.setAttribute('aria-disabled', usable ? 'false' : 'true');
      btn.dataset.unavailable = usable ? 'false' : 'true';
    }

    for (const [id, g] of this.groupEls.entries()) {
      const active =
        id === this.openGroupId ||
        (!activeLinearStructureId && g.ids.includes(activePlacementType)) ||
        (activeLinearStructureId && g.linearIds?.includes(activeLinearStructureId));
      const cls = `${CIRCLE} ${active ? 'border-teal-300 bg-teal-500/20 shadow-[0_0_12px_rgba(45,212,191,0.55)]' : 'border-amber-400/85 bg-slate-900/95 hover:border-teal-300 hover:scale-110 shadow-lg'} cursor-pointer`;
      if (g.circle.className !== cls) g.circle.className = cls;
    }
  }
}
