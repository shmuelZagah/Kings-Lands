/**
 * Units & Buildings Lab — hover explanations (src/tools/units_buildings/hoverTips.js)
 * Rest the mouse on anything with a `data-tip="..."` attribute for 1.5 s and a small note explains it in plain words.
 * One delegated listener per container, so re-rendering the panel never adds duplicates.
 */
export const HOVER_TIP_DELAY_MS = 1500;

export function installHoverTips(root, delayMs = HOVER_TIP_DELAY_MS) {
  if (!root || root.__hoverTipsInstalled) return;
  root.__hoverTipsInstalled = true;
  let timer = 0;
  let tipEl = null;

  const hide = () => {
    clearTimeout(timer);
    timer = 0;
    if (tipEl) { tipEl.remove(); tipEl = null; }
  };

  const show = (target) => {
    const text = target.getAttribute('data-tip');
    if (!text) return;
    tipEl = document.createElement('div');
    tipEl.textContent = text;
    tipEl.setAttribute('role', 'tooltip');
    Object.assign(tipEl.style, {
      position: 'fixed', zIndex: '99999', maxWidth: '240px', padding: '6px 9px', borderRadius: '8px',
      background: '#020617', color: '#e2e8f0', border: '1px solid #475569', font: '600 11px/1.35 system-ui, sans-serif',
      boxShadow: '0 6px 18px rgba(0,0,0,.45)', pointerEvents: 'none'
    });
    document.body.appendChild(tipEl);
    const r = target.getBoundingClientRect();
    const w = tipEl.offsetWidth;
    const h = tipEl.offsetHeight;
    const left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left));
    const below = r.bottom + 6 + h <= window.innerHeight;
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${below ? r.bottom + 6 : Math.max(6, r.top - h - 6)}px`;
  };

  root.addEventListener('mouseover', (e) => {
    const target = e.target?.closest?.('[data-tip]');
    if (!target || !root.contains(target)) return;
    hide();
    timer = setTimeout(() => show(target), delayMs);
  });
  root.addEventListener('mouseout', (e) => {
    const target = e.target?.closest?.('[data-tip]');
    if (target && !target.contains(e.relatedTarget)) hide();
  });
  root.addEventListener('mousedown', hide);
  root.addEventListener('wheel', hide, { passive: true });
  root.addEventListener('input', hide);
}
