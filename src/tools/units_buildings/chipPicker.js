/**
 * Kings Lands — chip picker (src/tools/units_buildings/chipPicker.js)
 *
 * One small UI used everywhere a list of ids is picked from a known set:
 * chosen items show as labels with an X, and a dropdown + "Add" puts the next one in.
 * Used for build traits (on units, buildings, partial buildings) and "base for partial buildings".
 */

const esc = (v) =>
  String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * @param {string} key   unique name of this picker (used by bindChipPickers)
 * @param {{id:string,name?:string}[]} options  everything that can be picked
 * @param {string[]} selected  ids already picked
 */
export function renderChipPickerHtml(key, options, selected, { emptyText = 'None', addText = 'Add', tip = '', groupByCategory = false } = {}) {
  const chosen = new Set(Array.isArray(selected) ? selected : []);
  const byId = new Map((options || []).map((o) => [o.id, o]));
  const renderChip = (id) => {
    const o = byId.get(id);
    return `<span class="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">${esc(o?.name || id)}<button type="button" data-chip-del="${esc(key)}" data-chip-id="${esc(id)}" aria-label="Remove ${esc(o?.name || id)}" class="text-rose-400 hover:text-rose-200 cursor-pointer font-black leading-none">×</button></span>`;
  };
  let chipsHtml = '';
  if (chosen.size === 0) {
    chipsHtml = `<div class="flex flex-wrap gap-1"><span class="text-[10px] text-slate-500">${esc(emptyText)}</span></div>`;
  } else if (groupByCategory) {
    const groups = new Map();
    for (const id of chosen) {
      const g = byId.get(id)?.group || 'Other';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(id);
    }
    chipsHtml = `<div class="flex flex-col gap-1">${[...groups.entries()]
      .map(([g, ids]) => `<div class="flex flex-wrap items-center gap-1"><span class="text-[9.5px] font-bold text-slate-400 mr-0.5">${esc(g)}:</span>${ids.map(renderChip).join('')}</div>`)
      .join('')}</div>`;
  } else {
    chipsHtml = `<div class="flex flex-wrap gap-1">${[...chosen].map(renderChip).join('')}</div>`;
  }
  const free = (options || []).filter((o) => !chosen.has(o.id));
  const renderSelectOpts = () => {
    if (!groupByCategory) return free.map((o) => `<option value="${esc(o.id)}">${esc(o.name || o.id)}</option>`).join('');
    const groups = new Map();
    for (const o of free) {
      const g = o.group || 'Other';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(o);
    }
    return [...groups.entries()]
      .map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((o) => `<option value="${esc(o.id)}">${esc(o.name || o.id)}</option>`).join('')}</optgroup>`)
      .join('');
  };
  return `
    <div class="flex flex-col gap-1" ${tip ? `data-tip="${esc(tip)}"` : ''}>
      ${chipsHtml}
      ${
        free.length
          ? `<div class="flex items-center gap-1.5">
              <select data-chip-select="${esc(key)}" class="flex-1 min-w-0 rounded bg-slate-900 border border-slate-700 px-1.5 py-1 text-[11px] font-bold text-slate-100">
                ${renderSelectOpts()}
              </select>
              <button type="button" data-chip-add="${esc(key)}" class="rounded bg-emerald-600 hover:bg-emerald-500 px-2 py-1 text-[11px] font-black text-slate-950 cursor-pointer">+ ${esc(addText)}</button>
            </div>`
          : ''
      }
    </div>`;
}

/**
 * @param {HTMLElement} root
 * @param {Record<string,{add:(id:string)=>void, remove:(id:string)=>void}>} handlers  by picker key
 */
export function bindChipPickers(root, handlers) {
  if (!root) return;
  root.querySelectorAll('[data-chip-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-chip-add');
      const sel = btn.parentElement?.querySelector(`[data-chip-select="${key}"]`);
      const id = sel?.value;
      if (id) handlers[key]?.add(id);
    });
  });
  root.querySelectorAll('[data-chip-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handlers[btn.getAttribute('data-chip-del')]?.remove(btn.getAttribute('data-chip-id'));
    });
  });
}
