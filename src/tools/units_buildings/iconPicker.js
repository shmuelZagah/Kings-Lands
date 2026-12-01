/**
 * Units & Buildings Lab — tiny picture picker (src/tools/units_buildings/iconPicker.js)
 * One round preview + Upload (+ optional Capture of the 3D view) + Clear. Used for category, building and upgrade pictures.
 * Pictures are stored as small `data:image` strings (see data/iconData.js); they are cropped square and shrunk so the data stays small.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const BTN = 'rounded bg-slate-800 hover:bg-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 cursor-pointer';

/** Read an image file -> square PNG data URL (svg is kept as it is). */
export function fileToIconDataUrl(file, size = 96) {
  return new Promise((resolve) => {
    if (!file) return resolve(null);
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const raw = String(reader.result || '');
      if (raw.startsWith('data:image/svg+xml')) return resolve(raw);
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const cv = document.createElement('canvas');
        cv.width = cv.height = size;
        const g = cv.getContext('2d');
        const s = Math.max(size / img.width, size / img.height);
        g.drawImage(img, (size - img.width * s) / 2, (size - img.height * s) / 2, img.width * s, img.height * s);
        resolve(cv.toDataURL('image/png'));
      };
      img.src = raw;
    };
    reader.readAsDataURL(file);
  });
}

/** `key` is a unique string for this control inside the panel. */
export function iconControlHtml(key, icon, { label = 'Icon', capture = false, title = '' } = {}) {
  const k = esc(key);
  return `
    <div class="flex items-center gap-1.5" ${title ? `title="${esc(title)}"` : ''}>
      <span class="relative inline-block h-7 w-7 shrink-0 overflow-hidden rounded-full border-2 border-amber-400/70 bg-slate-900">
        ${icon ? `<img src="${icon}" alt="" class="absolute inset-0 h-full w-full object-cover" />` : ''}
      </span>
      <label class="${BTN}">${esc(label)}<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" data-icon-file="${k}" class="hidden" /></label>
      ${capture ? `<button type="button" data-icon-capture="${k}" class="${BTN}">Capture</button>` : ''}
      ${icon ? `<button type="button" data-icon-clear="${k}" title="Remove picture" class="${BTN}">×</button>` : ''}
    </div>`;
}

/** handlers: { accept?(key) -> bool (only keys it owns are bound), set(key, dataUrl), clear(key), capture?(key) -> dataUrl|null } */
export function bindIconControls(root, handlers) {
  if (!root) return;
  const mine = (el, attr) => !handlers.accept || handlers.accept(el.getAttribute(attr));
  root.querySelectorAll('[data-icon-file]').forEach((inp) => mine(inp, 'data-icon-file') && inp.addEventListener('change', async (e) => {
    const url = await fileToIconDataUrl(e.target.files?.[0]);
    if (url) handlers.set(inp.getAttribute('data-icon-file'), url);
  }));
  root.querySelectorAll('[data-icon-clear]').forEach((b) => mine(b, 'data-icon-clear') && b.addEventListener('click', () => handlers.clear(b.getAttribute('data-icon-clear'))));
  root.querySelectorAll('[data-icon-capture]').forEach((b) => mine(b, 'data-icon-capture') && b.addEventListener('click', () => {
    const url = handlers.capture?.(b.getAttribute('data-icon-capture'));
    if (url) handlers.set(b.getAttribute('data-icon-capture'), url);
  }));
}
