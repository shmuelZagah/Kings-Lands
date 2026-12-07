/**
 * Kings Lands — Build Traits panel (src/tools/units_buildings/buildTraitsPanel.js)
 * Lives in the "Weapons & Tools" tab. A build trait is a label: units list the traits they have,
 * buildings and partial buildings list the traits a unit needs to build them.
 */

const esc = (v) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function renderBuildTraitsPanelHtml(stateManager) {
  const traits = Array.isArray(stateManager.buildingsData?.buildTraits) ? stateManager.buildingsData.buildTraits : [];
  const rows = traits
    .map(
      (t) => `<span class="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-amber-200" data-tip="${esc(t.id)}">${esc(t.name || t.id)}<button type="button" data-del-build-trait="${esc(t.id)}" aria-label="Delete trait ${esc(t.name || t.id)}" title="Delete this trait everywhere" class="text-rose-400 hover:text-rose-200 cursor-pointer font-black leading-none">×</button></span>`
    )
    .join('');
  return `
    <div class="rounded-xl border border-slate-800 bg-slate-950/90 p-2 flex flex-col gap-1.5 mt-2" data-tip="Build traits: labels that say who can build what. A unit lists the traits it has; a building or partial building lists the traits needed to build it.">
      <span class="text-xs font-black text-amber-300">🛠 Build Traits</span>
      <div class="flex flex-wrap gap-1">${rows || '<span class="text-[10px] text-slate-500">No build traits yet</span>'}</div>
      <div class="flex items-center gap-1.5">
        <input type="text" id="ub-new-build-trait" placeholder="New trait, e.g. tall_builder" class="flex-1 min-w-0 rounded bg-slate-900 border border-slate-700 focus:border-amber-400 px-2 py-1 text-xs font-bold text-slate-100 mono outline-none" />
        <button type="button" id="ub-btn-add-build-trait" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-xs font-black text-slate-950 cursor-pointer">+ Add</button>
      </div>
    </div>`;
}

/** @param {() => void} rerender  called after any change */
export function bindBuildTraitsPanel(root, stateManager, rerender, toast) {
  const add = () => {
    const inp = root?.querySelector('#ub-new-build-trait');
    if (!inp) return;
    const res = stateManager.addBuildTrait(inp.value);
    if (!res.ok) return toast?.(res.error, 3500);
    rerender();
  };
  root?.querySelector('#ub-btn-add-build-trait')?.addEventListener('click', add);
  root?.querySelector('#ub-new-build-trait')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      add();
    }
  });
  root?.querySelectorAll('[data-del-build-trait]').forEach((btn) => {
    btn.addEventListener('click', () => {
      stateManager.deleteBuildTrait(btn.getAttribute('data-del-build-trait'));
      rerender();
    });
  });
}
