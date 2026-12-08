/**
 * Kings Lands — Building Radial Menu & Bottom-Right Building Orb State Renderers
 * (src/ui/hud/buildingRadialRenderers.js)
 */
import * as THREE from 'three';
import { CommandTypes } from '../../core/commandBus.js';
import { BUILDING_SVG_ICONS, OPTION_SVG_ICONS, buildOrbDecorationsSvg } from './hudIcons.js';
import { getBuildingAbilities, abilityValue, abilityRadius, unmetRequirements } from '../../data/buildingRules.js';
import { resolveContiguousSpanSegmentWindow } from '../../data/linearStructureRules.js';
import { isIconData } from '../../data/iconData.js';


export const buildingRadialRendererMethods = {
  _renderMixedMultiBuildingState(selectedBlds) {
    this.nodesContainerEl.innerHTML = '';
    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[14px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-xs font-extrabold uppercase tracking-wider text-amber-300 text-center px-6">
          ${selectedBlds.length} Buildings Selected
        </div>
        ${this._buildOrbHpSectionHtml(selectedBlds)}
      </div>

      <div class="pointer-events-none absolute top-[92px] inset-x-7 z-20 rounded-2xl border border-teal-500/40 bg-slate-900/85 px-3 py-2.5 text-center shadow-inner">
        <div class="text-[11px] font-bold text-teal-300 leading-snug">
          Shared Rally Point Ready
        </div>
        <div class="text-[9.5px] text-slate-300 mt-1">
          Right-Click anywhere on the map to set a unified Rally Flag for all selected buildings.
        </div>
      </div>
    `;
  },

  _renderUnderConstructionState(bld, def, pct) {
    this.nodesContainerEl.innerHTML = '';
    const refundText = this._formatRefundText(def.cost);

    const floatBtn = document.createElement('button');
    floatBtn.type = 'button';
    floatBtn.style.left = '-23px';
    floatBtn.style.top = '-23px';
    floatBtn.className =
      'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-rose-500/90 bg-slate-950/95 hover:bg-rose-950 hover:border-rose-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer';
    floatBtn.innerHTML = OPTION_SVG_ICONS.demolish;
    this._applySpiralPopAnimation(floatBtn, 0, 0, 0);

    floatBtn.addEventListener('mouseenter', () => {
      this.tooltipEl.innerHTML = `
        <div class="text-[11px] font-extrabold text-rose-400 uppercase">Demolish (${pct}%)</div>
        <div class="text-[10px] font-semibold text-emerald-300 mono mt-0.5">${refundText}</div>
      `;
      this.tooltipEl.classList.remove('hidden');
    });
    floatBtn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    floatBtn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.button === 0) {
        this.commandBus.issue(CommandTypes.DEMOLISH_BUILDING, {
          team: 1,
          buildingId: bld.id
        });
        if (this.synthAudio) this.synthAudio.playHornAlert();
        this.close();
      }
    });
    this.nodesContainerEl.appendChild(floatBtn);

    const circumference = 2 * Math.PI * 28;
    const strokeOffset = circumference * (1 - pct / 100);

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[14px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 text-center px-6 truncate max-w-[195px]">
          ${bld.name}
        </div>
        ${this._buildOrbHpSectionHtml(bld)}
      </div>

      <div class="absolute top-[78px] inset-x-0 z-20 flex items-center justify-center gap-4">
        <div class="relative w-16 h-16 rounded-full bg-slate-950/90 border border-emerald-500/40 flex items-center justify-center shadow-inner">
          <svg class="pointer-events-none absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 64 64">
            <circle cx="32" cy="32" r="28" fill="none" stroke="rgba(30,41,59,0.85)" stroke-width="5"/>
            <circle cx="32" cy="32" r="28" fill="none" stroke="#22c55e" stroke-width="5" stroke-linecap="round" stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${strokeOffset.toFixed(1)}"/>
          </svg>
          <span class="mono text-xs font-extrabold text-emerald-300">${pct}%</span>
        </div>

        <button id="orb-btn-demolish" type="button" title="Demolish & Refund 45% (${refundText})" class="w-12 h-12 rounded-full border-2 border-rose-500/90 bg-slate-900/95 hover:bg-rose-950 hover:border-rose-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer">
          ${OPTION_SVG_ICONS.demolish}
        </button>
      </div>

      <div class="pointer-events-none absolute bottom-[24px] inset-x-8 text-center text-[9.5px] text-slate-300 mono">
        Refunds 45% (${refundText})
      </div>
    `;

    this.orbPanelEl.querySelector('#orb-btn-demolish')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.commandBus.issue(CommandTypes.DEMOLISH_BUILDING, {
        team: 1,
        buildingId: bld.id
      });
      if (this.synthAudio) this.synthAudio.playHornAlert();
      this.close();
    });
  },

  _abilitySummaryLines(def) {
    const lines = [];
    const r = abilityRadius(def);
    for (const a of getBuildingAbilities(def)) {
      if (a.type === 'heal_aura') {
        lines.push(`Heals nearby units • ${r}m`);
      } else if (a.type === 'buff_aura') {
        const parts = [];
        const atk = abilityValue(a, 'attackPercent');
        const def_ = abilityValue(a, 'defensePercent');
        const rng = abilityValue(a, 'rangePercent');
        if (atk) parts.push(`Attack +${atk}%`);
        if (def_) parts.push(`Defense +${def_}%`);
        if (rng) parts.push(`Range +${rng}%`);
        lines.push(`${parts.join(' • ') || 'Battle boost'} • ${r}m`);
      }
    }
    return lines;
  },

  _renderPassiveBuildingState(bld, selectedBlds, def) {
    this.nodesContainerEl.innerHTML = '';
    this.tooltipEl.classList.add('hidden');

    const titleText =
      selectedBlds.length > 1 ? `${selectedBlds.length}x ${bld.name}` : bld.name;
    const lines = this._abilitySummaryLines(def || {});

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[14px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-xs font-extrabold uppercase tracking-wider text-amber-300 text-center px-6">
          ${titleText}
        </div>
        <div class="mono text-[9.5px] font-bold text-sky-300 mt-0.5">
          Level ${bld.level} • XP ${bld.xp}/${bld.xpToNextLevel}
        </div>
        ${this._buildOrbHpSectionHtml(selectedBlds)}
      </div>

      <div class="pointer-events-none absolute top-[98px] inset-x-7 z-20 rounded-2xl border border-teal-500/40 bg-slate-900/85 px-3 py-2 text-center shadow-inner">
        ${lines.map((l) => `<div class="text-[11px] font-bold text-teal-300 leading-snug">${l}</div>`).join('')}
      </div>
    `;
  },

  /** Who is inside. `withBack` = the building also does other things, so a back circle returns to its normal buttons. */
  _renderWatchtowerGarrisonState(bld, withBack = false) {
    this.nodesContainerEl.innerHTML = '';
    const slots = bld.garrisonSlots || [];
    const maxSlots = bld.maxGarrison || 2;
    const hasAnyGarrison = slots.length > 0;

    // Circles: [eject all] + one per slot (+ back).
    const total = 1 + maxSlots + (withBack ? 1 : 0);
    const offsets = this._computeTightClusterOffsets(total);
    let n = 0;
    const place = (btn, i) => {
      this._applySpiralPopAnimation(btn, offsets[i].x, offsets[i].y, i);
      this.nodesContainerEl.appendChild(btn);
    };
    place(this._createEjectAllCircleButton(bld, hasAnyGarrison, offsets[n].x, offsets[n].y, false), n++);
    for (let s = 0; s < maxSlots; s++, n++) {
      place(this._createGarrisonSlotCircleButton(bld, s, slots[s] || null, offsets[n].x, offsets[n].y, false), n);
    }
    if (withBack) place(this._createGarrisonBackButton(offsets[n].x, offsets[n].y, false), n);

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[14px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-xs font-extrabold uppercase tracking-wider text-amber-300">${bld.name}</div>
        <div class="mono text-[9.5px] font-bold text-teal-300">
          Garrison: ${slots.length} / ${maxSlots}
        </div>
        ${this._buildOrbHpSectionHtml(bld)}
      </div>
      <div id="orb-garrison-nodes" class="absolute top-[84px] inset-x-4 bottom-[20px] z-20 flex flex-wrap items-center justify-center gap-2.5 px-3"></div>
    `;

    const orbNodes = this.orbPanelEl.querySelector('#orb-garrison-nodes');
    if (orbNodes) {
      const rel = (btn) => { btn.style.left = ''; btn.style.top = ''; btn.classList.remove('absolute'); btn.classList.add('relative'); orbNodes.appendChild(btn); };
      rel(this._createEjectAllCircleButton(bld, hasAnyGarrison, 0, 0, true));
      for (let s = 0; s < maxSlots; s++) rel(this._createGarrisonSlotCircleButton(bld, s, slots[s] || null, 0, 0, true));
      if (withBack) rel(this._createGarrisonBackButton(0, 0, true));
    }
  },

  _createGarrisonBackButton(centerX, centerY, isInsideOrb = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.left = `${Math.round(centerX - 23)}px`;
    btn.style.top = `${Math.round(centerY - 23)}px`;
    btn.className =
      'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer';
    btn.innerHTML = OPTION_SVG_ICONS.back_arrow;
    btn.title = 'Back';
    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.button !== 0) return;
      this.isGarrisonViewOpen = false;
      this._animateNextRender = true;
      this._lastRenderedKey = '';
      this.update();
      if (this.synthAudio) this.synthAudio.playFocusWhoosh();
    });
    return btn;
  },

  _createGarrisonSlotCircleButton(bld, slotIdx, occ, centerX, centerY, isInsideOrb = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.left = `${Math.round(centerX - 23)}px`;
    btn.style.top = `${Math.round(centerY - 23)}px`;

    if (occ) {
      const unitIcon = OPTION_SVG_ICONS[occ.unitType] || OPTION_SVG_ICONS.swordsman;
      btn.className =
        'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-teal-400 bg-slate-900/95 hover:border-amber-300 hover:scale-110 flex items-center justify-center shadow-[0_0_12px_rgba(45,212,191,0.5)] transition cursor-pointer';
      btn.innerHTML = `
        <div class="pointer-events-none relative z-10 flex items-center justify-center">${unitIcon}</div>
        <span class="pointer-events-none absolute -top-1 -right-1 z-20 px-1 rounded-full bg-teal-500 text-slate-950 font-extrabold text-[9px] border border-slate-950">#${slotIdx + 1}</span>
      `;
      btn.title = `Slot ${slotIdx + 1}: ${occ.name} (Click to Eject)`;

      if (!isInsideOrb) {
        btn.addEventListener('mouseenter', () => {
          this.tooltipEl.innerHTML = `
            <div class="text-[11px] font-extrabold text-teal-300 uppercase">${occ.name}</div>
            <div class="text-[9.5px] text-slate-300 mt-0.5">Click to eject company to rally flag</div>
          `;
          this.tooltipEl.classList.remove('hidden');
        });
        btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
      }

      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.button === 0) {
          this.commandBus.issue(CommandTypes.UNGARRISON_BUILDING, {
            team: 1,
            buildingId: bld.id,
            companyId: occ.companyId
          });
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
        }
      });
    } else {
      btn.className =
        'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-dashed border-slate-600 bg-slate-950/75 flex items-center justify-center shadow-inner cursor-default';
      btn.innerHTML = OPTION_SVG_ICONS.empty_slot;
      btn.title = `Empty Garrison Slot ${slotIdx + 1}`;

      if (!isInsideOrb) {
        btn.addEventListener('mouseenter', () => {
          this.tooltipEl.innerHTML = `
            <div class="text-[11px] font-extrabold text-slate-300 uppercase">Empty Slot #${slotIdx + 1}</div>
            <div class="text-[9.5px] text-slate-400 mt-0.5">Right-Click tower with infantry/archers</div>
          `;
          this.tooltipEl.classList.remove('hidden');
        });
        btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
      }
    }

    return btn;
  },

  _createEjectAllCircleButton(bld, hasAnyGarrison, centerX, centerY, isInsideOrb = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.left = `${Math.round(centerX - 23)}px`;
    btn.style.top = `${Math.round(centerY - 23)}px`;
    btn.className = hasAnyGarrison
      ? 'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-amber-400/90 bg-slate-900/95 hover:border-rose-400 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer'
      : 'pointer-events-auto absolute w-[46px] h-[46px] rounded-full border-2 border-slate-700 bg-slate-900/60 opacity-40 grayscale flex items-center justify-center cursor-not-allowed';
    btn.innerHTML = OPTION_SVG_ICONS.ungarrison;
    btn.title = 'Eject All Garrisoned Companies';

    if (!isInsideOrb) {
      btn.addEventListener('mouseenter', () => {
        this.tooltipEl.innerHTML = `
          <div class="text-[11px] font-extrabold text-amber-300 uppercase">Eject All</div>
          <div class="text-[9.5px] text-slate-300 mt-0.5">Evacuates all companies to the rally flag</div>
        `;
        this.tooltipEl.classList.remove('hidden');
      });
      btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    }

    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (e.button === 0 && hasAnyGarrison) {
        this.commandBus.issue(CommandTypes.UNGARRISON_BUILDING, {
          team: 1,
          buildingId: bld.id,
          companyId: null
        });
        if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      }
    });
    return btn;
  },

  _renderCompletedBuildingState(primaryBld, selectedBlds, def, items) {
    this.nodesContainerEl.innerHTML = '';
    const offsets = this._computeTightClusterOffsets(items.length);
    const circumference = 2 * Math.PI * 19;

    if (selectedBlds.length === 1) {
      for (let i = 0; i < items.length; i++) {
        const strokeOffset = circumference * (1 - (items[i].progressPermille || 0) / 1000);
        const btn = this._createOptionCircleButton(
          items[i],
          offsets[i].x,
          offsets[i].y,
          circumference,
          strokeOffset,
          false
        );
        this._applySpiralPopAnimation(btn, offsets[i].x, offsets[i].y, i);
        this.nodesContainerEl.appendChild(btn);
      }
    }

    const titleText =
      selectedBlds.length > 1 ? `${selectedBlds.length}x ${primaryBld.name}` : primaryBld.name;

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[12px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 text-center px-6 truncate max-w-[195px]">
          ${titleText}
        </div>
        <div class="mono text-[9px] font-bold text-sky-300">
          ${def.canAutoLevel ? `Lv.${primaryBld.level} • XP ${primaryBld.xp}/${primaryBld.xpToNextLevel}` : `Level ${primaryBld.level}`}
        </div>
        ${this._buildOrbHpSectionHtml(selectedBlds)}
      </div>
      <div id="orb-action-nodes" class="absolute top-[84px] inset-x-4 bottom-[20px] z-20 flex flex-wrap items-center justify-center gap-2.5 px-3"></div>
    `;

    const orbNodes = this.orbPanelEl.querySelector('#orb-action-nodes');
    if (orbNodes) {
      for (let i = 0; i < items.length; i++) {
        const strokeOffset = circumference * (1 - (items[i].progressPermille || 0) / 1000);
        const btn = this._createOptionCircleButton(
          items[i],
          0,
          0,
          circumference,
          strokeOffset,
          true
        );
        orbNodes.appendChild(btn);
      }
    }
  },

  _createOptionCircleButton(
    item,
    x,
    y,
    circumference,
    strokeOffset,
    isRelativeInOrb = false
  ) {
    const btn = document.createElement('button');
    btn.type = 'button';
    if (!isRelativeInOrb) {
      btn.style.left = `${Math.round(x - 23)}px`;
      btn.style.top = `${Math.round(y - 23)}px`;
    }

    const posCls = isRelativeInOrb ? 'relative' : 'absolute';
    const isGarrisonEmpty = Boolean(item.isGarrisonSlotBtn && !item.occ);
    const isGarrisonOcc = Boolean(item.isGarrisonSlotBtn && item.occ);
    const isDisabled = !isGarrisonEmpty && !item.canAfford && item.count === 0;

    if (item.isLinearBuildBtn) btn.dataset.linearBuild = item.linearTypeId;
    if (item.isGarrisonSlotBtn) btn.dataset.garrisonSlot = String(item.slotIdx);
    if (item.isGarrisonEjectAllBtn) btn.dataset.garrisonEjectAll = '1';
    if (item.isOnSpanAction) {
      if (item.kind === 'convert') {
        btn.dataset.onSpanConvert = `${item.slot.id}:${item.entry.buildingId}`;
      } else {
        btn.dataset.rebuildSpanGap = `${item.missingSlot.spanId}:${item.missingSlot.slotIndex}`;
      }
    }

    if (isGarrisonEmpty) {
      btn.className = `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-dashed border-slate-600 bg-slate-950/75 flex items-center justify-center shadow-inner cursor-default`;
    } else if (isGarrisonOcc) {
      btn.className = `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-teal-400 bg-slate-900/95 hover:border-amber-300 hover:scale-110 flex items-center justify-center shadow-[0_0_12px_rgba(45,212,191,0.5)] transition cursor-pointer`;
    } else {
      btn.className = isDisabled
        ? `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-slate-700 bg-slate-900/85 opacity-45 grayscale flex items-center justify-center shadow-inner cursor-not-allowed`
        : `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-[0_4px_14px_rgba(0,0,0,0.85)] transition cursor-pointer`;
    }

    const showProgress = Boolean(item.isActiveProduction && item.count > 0);
    const iconSvg = this._getIconSvgForItem(item);
    btn.title = `${item.name} (${item.costText})`;
    btn.setAttribute('aria-label', btn.title);
    if (isDisabled) btn.setAttribute('aria-disabled', 'true');

    const badgeText = isGarrisonOcc ? `#${item.slotIdx + 1}` : (item.isPopHold ? 'HOLD' : item.count);
    const showBadge = isGarrisonOcc || (!item.isGarrisonSlotBtn && item.count > 0);

    btn.innerHTML = `
      <svg class="pointer-events-none absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 46 46">
        <circle cx="23" cy="23" r="19" fill="none" stroke="rgba(30,41,59,0.75)" stroke-width="3"/>
        ${
          showProgress
            ? `<circle data-prog-opt="${item.id}" cx="23" cy="23" r="19" fill="none" stroke="${item.isPopHold ? '#f59e0b' : '#2dd4bf'}" stroke-width="3.2" stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${strokeOffset.toFixed(1)}"/>`
            : ''
        }
      </svg>
      <div class="pointer-events-none relative z-10 flex items-center justify-center">
        ${iconSvg}
      </div>
      ${
        showBadge
          ? `<span class="pointer-events-none absolute -top-1 -right-1 z-20 min-w-[18px] h-[18px] px-1 rounded-full ${item.isPopHold ? 'bg-amber-400' : 'bg-teal-500'} text-slate-950 font-extrabold text-[10px] flex items-center justify-center border border-slate-950 shadow">
              ${badgeText}
            </span>`
          : ''
      }
    `;

    if (!isRelativeInOrb) {
      btn.addEventListener('mouseenter', () => {
        this.tooltipEl.innerHTML = `
          <div class="text-[11px] font-extrabold text-amber-300 uppercase">${item.name}${item.isPopHold ? ' — HOLD (Full Pop)' : ''}</div>
          <div class="text-[10px] font-semibold ${item.costHtml ? '' : item.isPopHold ? 'text-amber-300' : item.canAfford ? 'text-teal-300' : 'text-rose-400'} mono mt-0.5">${item.note ? `<span class="text-slate-300">${item.note}</span>` : item.costHtml || (item.isPopHold ? 'Waiting for House / Population Space (99%)' : item.costText)}</div>
        `;
        this.tooltipEl.classList.remove('hidden');
      });
      btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
    }

    btn.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.preventDefault();

      const currentSelectedBlds = this.getSelectedBuildings();
      if (currentSelectedBlds.length === 0) return;

      if (e.button === 0) {
        if (item.isHeroesMenuBtn) {
          this.tooltipEl?.classList.add('hidden');
          this.isHeroSubmenuOpen = true;
          this._animateNextRender = true;
          this._lastRenderedKey = '';
          this.update();
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isGarrisonDoorBtn) {
          this.tooltipEl?.classList.add('hidden');
          this.isGarrisonViewOpen = true;
          this._animateNextRender = true;
          this._lastRenderedKey = '';
          this.update();
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isSlotsMenuBtn) {
          this.tooltipEl?.classList.add('hidden');
          this.isSlotsViewOpen = true;
          this.selectedSlotRef = null;
          this._animateNextRender = true;
          this._lastRenderedKey = '';
          this.update();
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isBackBtn) {
          this.tooltipEl?.classList.add('hidden');
          this.isHeroSubmenuOpen = false;
          this.isSlotsViewOpen = false;
          this.selectedSlotRef = null;
          this._animateNextRender = true;
          this._lastRenderedKey = '';
          this.update();
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isGarrisonSlotBtn) {
          if (item.occ) {
            this.commandBus.issue(CommandTypes.UNGARRISON_BUILDING, {
              team: 1,
              buildingId: item.buildingId,
              companyId: item.occ.companyId
            });
            if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          }
          return;
        }
        if (item.isGarrisonEjectAllBtn) {
          this.commandBus.issue(CommandTypes.UNGARRISON_BUILDING, {
            team: 1,
            buildingId: item.buildingId,
            companyId: null
          });
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isReplaceBtn) {
          if (!item.canAfford) return;
          this.commandBus.issue(CommandTypes.REPLACE_BUILDING, {
            team: currentSelectedBlds[0].team,
            hostBuildingId: currentSelectedBlds[0].id,
            partialId: item.replacePartialId,
            autoPickWorker: true
          });
          this.tooltipEl?.classList.add('hidden');
          this._lastRenderedKey = '';
          if (this.synthAudio) this.synthAudio.playHornAlert();
          this.update();
          return;
        }
        if (item.isLinearBuildBtn) {
          if (!item.canAfford) return;
          this.tooltipEl?.classList.add('hidden');
          this.onStartLinearStructureFromBuilding?.(item.linearTypeId, currentSelectedBlds[0]);
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
          return;
        }
        if (item.isOnSpanAction) {
          if (!item.canAfford) return;
          if (item.kind === 'convert') {
            this.commandBus.issue(CommandTypes.BUILD_IN_SLOT, {
              team: item.hostBld.team,
              hostBuildingId: item.hostBld.id,
              slotId: item.slot.id,
              slotIndex: item.hostBld.spanMeta?.slotIndex | 0,
              buildingType: item.entry.buildingId,
              autoPickWorker: true
            });
          } else {
            this.commandBus.issue(CommandTypes.REBUILD_SPAN_GAP, {
              team: item.hostBld.team,
              spanId: item.missingSlot.spanId,
              slotIndex: item.missingSlot.slotIndex,
              autoPickWorker: true
            });
          }
          this.tooltipEl?.classList.add('hidden');
          this._lastRenderedKey = '';
          if (this.synthAudio) this.synthAudio.playHornAlert();
          this.update();
          return;
        }
        if (!item.canAfford) return;
        const targetBld = this._pickBestBuildingForProduction(
          currentSelectedBlds,
          item.id,
          item.isUpgrade
        );
        if (!targetBld) return;

        if (item.isUpgrade) {
          this.commandBus.issue(CommandTypes.INSTANT_UPGRADE_BUILDING, {
            team: 1,
            buildingId: targetBld.id
          });
        } else {
          this.commandBus.issue(CommandTypes.QUEUE_PRODUCTION, {
            team: 1,
            buildingId: targetBld.id,
            optionId: item.id
          });
        }
        if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      } else if (e.button === 2) {
        const cancelBld =
          this._pickBestBuildingForCancel(currentSelectedBlds, item.id) ||
          currentSelectedBlds[0];
        if (cancelBld) {
          this.commandBus.issue(CommandTypes.CANCEL_PRODUCTION, {
            team: 1,
            buildingId: cancelBld.id,
            optionId: item.id
          });
        }
      }
    });

    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    return btn;
  },

  _renderHostSlotsState(hostBld, hostDef, circleSlots, allBuildings, eco, withBackToHost = false) {
    this.nodesContainerEl.innerHTML = '';

    const occupants = new Map();
    for (let i = 0; i < allBuildings.length; i++) {
      const ob = allBuildings[i];
      if (ob && ob.hp > 0 && ob.slotMeta && ob.slotMeta.hostBuildingId === hostBld.id) {
        occupants.set(`${ob.slotMeta.slotId}:${ob.slotMeta.slotIndex}`, ob);
      }
    }

    const activeSlot = this.selectedSlotRef
      ? circleSlots.find((s) => s.id === this.selectedSlotRef.slotId)
      : null;

    if (activeSlot && this.selectedSlotRef.slotIndex >= 0 && this.selectedSlotRef.slotIndex < (activeSlot.count | 0)) {
      const sIdx = this.selectedSlotRef.slotIndex;
      const currentOcc = occupants.get(`${activeSlot.id}:${sIdx}`) || null;
      const entries = (activeSlot.allowed || []).filter((e) => Boolean(this.buildingDefs[e.buildingId]));
      const totalButtons = entries.length + 1;
      const offsets = this._computeTightClusterOffsets(totalButtons);

      const makeBack = (cx, cy, insideOrb) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        if (!insideOrb) {
          btn.style.left = `${Math.round(cx - 23)}px`;
          btn.style.top = `${Math.round(cy - 23)}px`;
        }
        const posCls = insideOrb ? 'relative' : 'absolute';
        btn.className = `pointer-events-auto ${posCls} w-[44px] h-[44px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer`;
        btn.innerHTML = OPTION_SVG_ICONS.back_arrow;
        btn.title = 'Back to Slots';
        btn.setAttribute('aria-label', btn.title);
        btn.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button !== 0) return;
          this.tooltipEl?.classList.add('hidden');
          this.isSlotsViewOpen = false;
          this.selectedSlotRef = null;
          this._animateNextRender = true;
          this._lastRenderedKey = '';
          this.update();
          if (this.synthAudio) this.synthAudio.playFocusWhoosh();
        });
        return btn;
      };

      const makeAddonBtn = (entry, cx, cy, insideOrb) => {
        const tDef = this.buildingDefs[entry.buildingId];
        const missing = unmetRequirements(tDef, allBuildings, hostBld.team, this.buildingDefs);
        const canAfford = this._canAffordCost(tDef.cost, eco);
        const usable = missing.length === 0 && canAfford;
        const buildSec = Math.round((tDef.buildTimeTicks || 900) / 20);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.slotAddonBuilding = entry.buildingId;
        if (!insideOrb) {
          btn.style.left = `${Math.round(cx - 23)}px`;
          btn.style.top = `${Math.round(cy - 23)}px`;
        }
        const posCls = insideOrb ? 'relative' : 'absolute';
        btn.className = usable
          ? `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center overflow-hidden shadow-[0_4px_14px_rgba(0,0,0,0.85)] transition cursor-pointer`
          : `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-slate-700 bg-slate-900/80 opacity-45 grayscale flex items-center justify-center overflow-hidden shadow-inner cursor-not-allowed`;

        const iconHtml = isIconData(tDef.icon)
          ? `<img src="${tDef.icon}" alt="" draggable="false" class="pointer-events-none h-full w-full object-cover" />`
          : (BUILDING_SVG_ICONS[entry.buildingId] || OPTION_SVG_ICONS[entry.buildingId] || BUILDING_SVG_ICONS.watchtower);
        btn.innerHTML = `<div class="pointer-events-none flex items-center justify-center w-full h-full">${iconHtml}</div>`;
        btn.title = currentOcc
          ? `${tDef.name} (Replaces ${currentOcc.name}, No refund)`
          : `${tDef.name} (${this._formatCostText(tDef.cost)})`;
        btn.setAttribute('aria-label', btn.title);

        if (!insideOrb) {
          btn.addEventListener('mouseenter', () => {
            const missingTxt = missing
              .map((r) => `${this.buildingDefs[r.building]?.name || r.building} Lv.${r.level}`)
              .join(', ');
            this.tooltipEl.innerHTML = `
              <div class="text-[11px] font-extrabold text-amber-300 uppercase">${tDef.name}</div>
              <div class="text-[10px] font-semibold mono mt-0.5">${this._costHtml(tDef.cost, eco, false, buildSec)}</div>
              ${currentOcc ? `<div class="text-[9.5px] font-bold text-amber-300 mt-0.5">Replaces ${currentOcc.name} (No refund)</div>` : ''}
              ${missingTxt ? `<div class="text-[9.5px] font-bold text-rose-400 mt-0.5">Needs: ${missingTxt}</div>` : ''}
            `;
            this.tooltipEl.classList.remove('hidden');
          });
          btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
        }

        btn.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          if (e.button !== 0 || !usable) return;
          this.commandBus.issue(CommandTypes.BUILD_IN_SLOT, {
            team: hostBld.team,
            hostBuildingId: hostBld.id,
            slotId: activeSlot.id,
            slotIndex: sIdx,
            buildingType: entry.buildingId,
            autoPickWorker: true
          });
          this.tooltipEl.classList.add('hidden');
          this.selectedSlotRef = null;
          this.isSlotsViewOpen = !withBackToHost;
          this._lastRenderedKey = '';
          if (this.synthAudio) this.synthAudio.playHornAlert();
          this.update();
        });
        btn.addEventListener('contextmenu', (e) => e.preventDefault());
        return btn;
      };

      for (let i = 0; i < entries.length; i++) {
        const b = makeAddonBtn(entries[i], offsets[i].x, offsets[i].y, false);
        this._applySpiralPopAnimation(b, offsets[i].x, offsets[i].y, i);
        this.nodesContainerEl.appendChild(b);
      }
      const backBtn = makeBack(offsets[entries.length].x, offsets[entries.length].y, false);
      this._applySpiralPopAnimation(backBtn, offsets[entries.length].x, offsets[entries.length].y, entries.length);
      this.nodesContainerEl.appendChild(backBtn);

      const slotTitle = activeSlot.label || activeSlot.id;
      this.orbPanelEl.innerHTML = `
        ${buildOrbDecorationsSvg()}
        <div class="pointer-events-none absolute top-[12px] inset-x-0 z-10 flex flex-col items-center justify-center">
          <div class="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 text-center px-6 truncate max-w-[195px]">
            ${slotTitle} #${sIdx + 1}
          </div>
          <div class="mono text-[9px] font-bold ${currentOcc ? 'text-amber-200' : 'text-teal-300'}">
            ${currentOcc ? `Replace ${currentOcc.name} (No refund)` : 'Empty Slot — Choose Add-on'}
          </div>
          ${this._buildOrbHpSectionHtml(hostBld)}
        </div>
        <div id="orb-slot-addons" class="absolute top-[84px] inset-x-4 bottom-[20px] z-20 flex flex-wrap items-center justify-center gap-2 px-3"></div>
      `;
      const orbNodes = this.orbPanelEl.querySelector('#orb-slot-addons');
      if (orbNodes) {
        for (let i = 0; i < entries.length; i++) {
          orbNodes.appendChild(makeAddonBtn(entries[i], 0, 0, true));
        }
        orbNodes.appendChild(makeBack(0, 0, true));
      }
      return;
    }

    // Slot selector view across all circle slots on this host building
    const flattened = [];
    for (let s = 0; s < circleSlots.length; s++) {
      const slot = circleSlots[s];
      const count = Math.max(1, (slot.count | 0) || 1);
      for (let idx = 0; idx < count; idx++) {
        flattened.push({
          slotDef: slot,
          slotIndex: idx,
          num: flattened.length + 1,
          occ: occupants.get(`${slot.id}:${idx}`) || null
        });
      }
    }

    const totalItems = flattened.length + (withBackToHost ? 1 : 0);
    const offsets = this._computeTightClusterOffsets(totalItems);

    const makeSlotPosBtn = (item, cx, cy, insideOrb) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.hostSlotPick = `${item.slotDef.id}:${item.slotIndex}`;
      if (!insideOrb) {
        btn.style.left = `${Math.round(cx - 21)}px`;
        btn.style.top = `${Math.round(cy - 21)}px`;
      }
      const posCls = insideOrb ? 'relative' : 'absolute';
      const occ = item.occ;
      const occDef = occ ? this.buildingDefs[occ.type] : null;
      btn.className = occ
        ? `pointer-events-auto ${posCls} w-[42px] h-[42px] rounded-full border-2 border-teal-400 bg-slate-900/95 hover:border-amber-300 hover:scale-110 flex items-center justify-center shadow-[0_0_12px_rgba(45,212,191,0.4)] transition cursor-pointer`
        : `pointer-events-auto ${posCls} w-[42px] h-[42px] rounded-full border-2 border-dashed border-amber-400/75 bg-slate-950/90 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-lg transition cursor-pointer`;

      const innerIcon = occ
        ? (isIconData(occDef?.icon)
            ? `<img src="${occDef.icon}" alt="" draggable="false" class="pointer-events-none h-full w-full rounded-full object-cover" />`
            : (BUILDING_SVG_ICONS[occ.type] || BUILDING_SVG_ICONS.watchtower))
        : OPTION_SVG_ICONS.empty_slot;
      btn.innerHTML = `
        <div class="pointer-events-none relative z-10 flex items-center justify-center w-full h-full">${innerIcon}</div>
        <span class="pointer-events-none absolute -top-1 -right-1 z-20 px-1 rounded-full ${occ ? 'bg-teal-400' : 'bg-amber-400'} text-slate-950 font-extrabold text-[8.5px] border border-slate-950">#${item.num}</span>
      `;
      const slotLabel = item.slotDef.label || item.slotDef.id;
      btn.title = occ
        ? `${slotLabel} #${item.slotIndex + 1}: ${occ.name} (Click to replace)`
        : `${slotLabel} #${item.slotIndex + 1}: Empty (Click to build)`;
      btn.setAttribute('aria-label', btn.title);

      if (!insideOrb) {
        btn.addEventListener('mouseenter', () => {
          this.tooltipEl.innerHTML = `
            <div class="text-[11px] font-extrabold text-amber-300 uppercase">${slotLabel} #${item.slotIndex + 1}</div>
            <div class="text-[9.5px] ${occ ? 'text-teal-300' : 'text-slate-300'} mt-0.5">${occ ? `${occ.name} — Click to replace` : 'Empty slot — Click to build'}</div>
          `;
          this.tooltipEl.classList.remove('hidden');
        });
        btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
      }

      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.button !== 0) return;
        this.tooltipEl?.classList.add('hidden');
        this.selectedSlotRef = { slotId: item.slotDef.id, slotIndex: item.slotIndex };
        this._animateNextRender = true;
        this._lastRenderedKey = '';
        this.update();
        if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      });
      return btn;
    };

    const makeHostBackBtn = (cx, cy, insideOrb) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (!insideOrb) {
        btn.style.left = `${Math.round(cx - 21)}px`;
        btn.style.top = `${Math.round(cy - 21)}px`;
      }
      const posCls = insideOrb ? 'relative' : 'absolute';
      btn.className = `pointer-events-auto ${posCls} w-[42px] h-[42px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer`;
      btn.innerHTML = OPTION_SVG_ICONS.back_arrow;
      btn.title = 'Back';
      btn.setAttribute('aria-label', btn.title);
      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.button !== 0) return;
        this.tooltipEl?.classList.add('hidden');
        this.isSlotsViewOpen = false;
        this.selectedSlotRef = null;
        this._animateNextRender = true;
        this._lastRenderedKey = '';
        this.update();
        if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      });
      return btn;
    };

    for (let i = 0; i < flattened.length; i++) {
      const b = makeSlotPosBtn(flattened[i], offsets[i].x, offsets[i].y, false);
      this._applySpiralPopAnimation(b, offsets[i].x, offsets[i].y, i);
      this.nodesContainerEl.appendChild(b);
    }
    if (withBackToHost) {
      const bBack = makeHostBackBtn(offsets[flattened.length].x, offsets[flattened.length].y, false);
      this._applySpiralPopAnimation(bBack, offsets[flattened.length].x, offsets[flattened.length].y, flattened.length);
      this.nodesContainerEl.appendChild(bBack);
    }

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[12px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 text-center px-6 truncate max-w-[195px]">
          ${hostBld.name} Add-ons
        </div>
        <div class="mono text-[9px] font-bold text-teal-300">
          Slots: ${occupants.size} / ${flattened.length}
        </div>
        ${this._buildOrbHpSectionHtml(hostBld)}
      </div>
      <div id="orb-host-slots" class="absolute top-[84px] inset-x-4 bottom-[20px] z-20 flex flex-wrap items-center justify-center gap-2 px-3"></div>
    `;
    const orbNodes = this.orbPanelEl.querySelector('#orb-host-slots');
    if (orbNodes) {
      for (let i = 0; i < flattened.length; i++) {
        orbNodes.appendChild(makeSlotPosBtn(flattened[i], 0, 0, true));
      }
      if (withBackToHost) {
        orbNodes.appendChild(makeHostBackBtn(0, 0, true));
      }
    }
  },

  _renderOnSpanSlotsState(
    hostBld,
    _hostDef,
    onSpanSlots,
    owningSpan,
    missingSpanSlots,
    allBuildings,
    activeBldMap,
    eco,
    withBackToHost = false
  ) {
    this.nodesContainerEl.innerHTML = '';

    const actions = [];
    for (let s = 0; s < onSpanSlots.length; s++) {
      const slot = onSpanSlots[s];
      const occSegs = Math.max(1, (slot.occupiesSegments | 0) || 1);
      const win = owningSpan
        ? resolveContiguousSpanSegmentWindow(
            owningSpan,
            hostBld.spanMeta?.slotIndex | 0,
            occSegs,
            activeBldMap,
            owningSpan.segmentLength || 5
          )
        : { ok: false, reason: 'No active span' };
      for (const entry of slot.allowed || []) {
        const tDef = this.buildingDefs[entry.buildingId];
        if (!tDef) continue;
        const missingReqs = unmetRequirements(tDef, allBuildings, hostBld.team, this.buildingDefs);
        const canAfford = this._canAffordCost(tDef.cost, eco);
        const usable = Boolean(win.ok && missingReqs.length === 0 && canAfford);
        actions.push({
          kind: 'convert',
          slot,
          entry,
          tDef,
          occSegs,
          win,
          missingReqs,
          usable
        });
      }
    }

    for (let m = 0; m < (missingSpanSlots || []).length; m++) {
      const ms = missingSpanSlots[m];
      const mDef = this.buildingDefs[ms.buildingId];
      if (!mDef) continue;
      const canAfford = this._canAffordCost(mDef.cost, eco);
      actions.push({
        kind: 'rebuild',
        missingSlot: ms,
        tDef: mDef,
        usable: canAfford
      });
    }

    const totalItems = actions.length + (withBackToHost ? 1 : 0);
    const offsets = this._computeTightClusterOffsets(totalItems);

    const makeActionBtn = (act, cx, cy, insideOrb) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (act.kind === 'convert') {
        btn.dataset.onSpanConvert = `${act.slot.id}:${act.entry.buildingId}`;
      } else {
        btn.dataset.rebuildSpanGap = `${act.missingSlot.spanId}:${act.missingSlot.slotIndex}`;
      }
      if (!insideOrb) {
        btn.style.left = `${Math.round(cx - 23)}px`;
        btn.style.top = `${Math.round(cy - 23)}px`;
      }
      const posCls = insideOrb ? 'relative' : 'absolute';
      const borderCol = act.kind === 'rebuild' ? 'border-emerald-400/90' : 'border-amber-400/90';
      btn.className = act.usable
        ? `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 ${borderCol} bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center overflow-hidden shadow-[0_4px_14px_rgba(0,0,0,0.85)] transition cursor-pointer`
        : `pointer-events-auto ${posCls} w-[46px] h-[46px] rounded-full border-2 border-slate-700 bg-slate-900/80 opacity-45 grayscale flex items-center justify-center overflow-hidden shadow-inner cursor-not-allowed`;

      const iconHtml = isIconData(act.tDef.icon)
        ? `<img src="${act.tDef.icon}" alt="" draggable="false" class="pointer-events-none h-full w-full object-cover" />`
        : (BUILDING_SVG_ICONS[act.tDef.id] || OPTION_SVG_ICONS[act.tDef.id] || BUILDING_SVG_ICONS.wall_segment);
      btn.innerHTML = `<div class="pointer-events-none flex items-center justify-center w-full h-full">${iconHtml}</div>`;

      const buildSec = Math.round((act.tDef.buildTimeTicks || 600) / 20);
      if (act.kind === 'convert') {
        btn.title = `Convert ${act.occSegs} seg(s) → ${act.tDef.name} (No refund)`;
      } else {
        btn.title = `Rebuild Gap #${act.missingSlot.slotIndex + 1} (${act.tDef.name})`;
      }
      btn.setAttribute('aria-label', btn.title);

      if (!insideOrb) {
        btn.addEventListener('mouseenter', () => {
          const missReqTxt = (act.missingReqs || [])
            .map((r) => `${this.buildingDefs[r.building]?.name || r.building} Lv.${r.level}`)
            .join(', ');
          const extraLine = act.kind === 'convert'
            ? (!act.win.ok
                ? `<div class="text-[9.5px] font-bold text-rose-400 mt-0.5">${act.win.reason}</div>`
                : `<div class="text-[9.5px] font-bold text-amber-300 mt-0.5">Replaces ${act.occSegs} segment(s) • No refund</div>`)
            : `<div class="text-[9.5px] font-bold text-emerald-300 mt-0.5">Rebuild missing slot #${act.missingSlot.slotIndex + 1}</div>`;
          this.tooltipEl.innerHTML = `
            <div class="text-[11px] font-extrabold text-amber-300 uppercase">${act.kind === 'rebuild' ? `Rebuild ${act.tDef.name}` : act.tDef.name}</div>
            <div class="text-[10px] font-semibold mono mt-0.5">${this._costHtml(act.tDef.cost, eco, false, buildSec)}</div>
            ${extraLine}
            ${missReqTxt ? `<div class="text-[9.5px] font-bold text-rose-400 mt-0.5">Needs: ${missReqTxt}</div>` : ''}
          `;
          this.tooltipEl.classList.remove('hidden');
        });
        btn.addEventListener('mouseleave', () => this.tooltipEl.classList.add('hidden'));
      }

      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.button !== 0 || !act.usable) return;
        if (act.kind === 'convert') {
          this.commandBus.issue(CommandTypes.BUILD_IN_SLOT, {
            team: hostBld.team,
            hostBuildingId: hostBld.id,
            slotId: act.slot.id,
            slotIndex: hostBld.spanMeta?.slotIndex | 0,
            buildingType: act.entry.buildingId,
            autoPickWorker: true
          });
        } else {
          this.commandBus.issue(CommandTypes.REBUILD_SPAN_GAP, {
            team: hostBld.team,
            spanId: act.missingSlot.spanId,
            slotIndex: act.missingSlot.slotIndex,
            autoPickWorker: true
          });
        }
        this.tooltipEl.classList.add('hidden');
        this.isSlotsViewOpen = false;
        this._lastRenderedKey = '';
        if (this.synthAudio) this.synthAudio.playHornAlert();
        this.update();
      });
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      return btn;
    };

    const makeBackBtn = (cx, cy, insideOrb) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      if (!insideOrb) {
        btn.style.left = `${Math.round(cx - 21)}px`;
        btn.style.top = `${Math.round(cy - 21)}px`;
      }
      const posCls = insideOrb ? 'relative' : 'absolute';
      btn.className = `pointer-events-auto ${posCls} w-[42px] h-[42px] rounded-full border-2 border-amber-400/90 bg-slate-950/95 hover:border-teal-300 hover:scale-110 flex items-center justify-center shadow-xl transition cursor-pointer`;
      btn.innerHTML = OPTION_SVG_ICONS.back_arrow;
      btn.title = 'Back';
      btn.setAttribute('aria-label', btn.title);
      btn.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (e.button !== 0) return;
        this.tooltipEl?.classList.add('hidden');
        this.isSlotsViewOpen = false;
        this._animateNextRender = true;
        this._lastRenderedKey = '';
        this.update();
        if (this.synthAudio) this.synthAudio.playFocusWhoosh();
      });
      return btn;
    };

    for (let i = 0; i < actions.length; i++) {
      const b = makeActionBtn(actions[i], offsets[i].x, offsets[i].y, false);
      this._applySpiralPopAnimation(b, offsets[i].x, offsets[i].y, i);
      this.nodesContainerEl.appendChild(b);
    }
    if (withBackToHost) {
      const bBack = makeBackBtn(offsets[actions.length].x, offsets[actions.length].y, false);
      this._applySpiralPopAnimation(bBack, offsets[actions.length].x, offsets[actions.length].y, actions.length);
      this.nodesContainerEl.appendChild(bBack);
    }

    this.orbPanelEl.innerHTML = `
      ${buildOrbDecorationsSvg()}
      <div class="pointer-events-none absolute top-[12px] inset-x-0 z-10 flex flex-col items-center justify-center">
        <div class="text-[11px] font-extrabold uppercase tracking-wider text-amber-300 text-center px-6 truncate max-w-[195px]">
          ${hostBld.name}
        </div>
        <div class="mono text-[9px] font-bold text-teal-300">
          ${owningSpan?.label || 'Linear Span'}${(missingSpanSlots || []).length ? ` • ${missingSpanSlots.length} gap(s)` : ''}
        </div>
        ${this._buildOrbHpSectionHtml(hostBld)}
      </div>
      <div id="orb-onspan-actions" class="absolute top-[84px] inset-x-4 bottom-[20px] z-20 flex flex-wrap items-center justify-center gap-2 px-3"></div>
    `;
    const orbNodes = this.orbPanelEl.querySelector('#orb-onspan-actions');
    if (orbNodes) {
      for (let i = 0; i < actions.length; i++) {
        orbNodes.appendChild(makeActionBtn(actions[i], 0, 0, true));
      }
      if (withBackToHost) {
        orbNodes.appendChild(makeBackBtn(0, 0, true));
      }
    }
  }
};
