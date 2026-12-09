/**
 * Shared persistence status chip + crash-backup recovery banner helper for all 3 Labs
 * (Units & Buildings Lab, Animation Lab / Studio, Hall of Heroes).
 */

import { dataRegistry } from '../data/dataRegistry.js';

export function formatPersistChip(status, defaultSavedText = 'Saved to files') {
  if (status?.saving) {
    return {
      cls: 'rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 whitespace-nowrap',
      text: 'Saving…'
    };
  }
  if (status?.readOnly) {
    return {
      cls: 'rounded-full border border-rose-500/50 bg-rose-950/60 px-2.5 py-0.5 text-[11px] font-bold text-rose-300 whitespace-nowrap',
      text: 'read-only: cannot save'
    };
  }
  if (status?.ok === false) {
    return {
      cls: 'rounded-full border border-rose-500/50 bg-rose-950/60 px-2.5 py-0.5 text-[11px] font-bold text-rose-300 whitespace-nowrap',
      text: status.error || 'Save failed'
    };
  }
  return {
    cls: 'rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300 whitespace-nowrap',
    text: defaultSavedText
  };
}

export function renderPersistChipHtml(id, status = null, defaultSavedText = 'Saved to files') {
  const s = status || dataRegistry.getPersistStatus();
  const fmt = formatPersistChip(s, defaultSavedText);
  return `<span id="${id}" class="${fmt.cls}">${fmt.text}</span>`;
}

export function renderBackupBannerHtml(prefix) {
  return `
    <div id="${prefix}-backup-banner" class="hidden items-center justify-between gap-3 border-b border-amber-500/40 bg-amber-950/70 px-4 py-1.5 text-xs text-amber-200">
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-extrabold text-amber-300">Unsaved local changes</span>
        <span class="text-amber-200/80 truncate">A previous file write failed and kept a local crash backup. Shipped data files are currently loaded.</span>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" id="${prefix}-btn-restore-backup" class="rounded bg-amber-500 hover:bg-amber-400 px-2.5 py-1 text-[11px] font-extrabold text-slate-950 cursor-pointer">Restore</button>
        <button type="button" id="${prefix}-btn-discard-backup" class="rounded border border-amber-400/50 bg-slate-900 hover:bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-amber-200 cursor-pointer">Discard</button>
      </div>
    </div>
  `;
}

export function bindPersistUi({
  rootContainer,
  chipSelector,
  prefix,
  defaultSavedText = 'Saved to files',
  onRestored = null
}) {
  if (!rootContainer) return { sync: () => {}, destroy: () => {} };

  const bannerSel = `#${prefix}-backup-banner`;
  const restoreSel = `#${prefix}-btn-restore-backup`;
  const discardSel = `#${prefix}-btn-discard-backup`;

  const sync = () => {
    const status = dataRegistry.getPersistStatus();
    const chip = rootContainer.querySelector(chipSelector);
    if (chip) {
      const fmt = formatPersistChip(status, defaultSavedText);
      chip.className = fmt.cls;
      chip.textContent = fmt.text;
    }
    const banner = rootContainer.querySelector(bannerSel);
    if (banner) {
      const hasBackup = Boolean(dataRegistry.getUnsavedBackup());
      banner.classList.toggle('hidden', !hasBackup);
      banner.classList.toggle('flex', hasBackup);
    }
  };

  const restoreBtn = rootContainer.querySelector(restoreSel);
  const discardBtn = rootContainer.querySelector(discardSel);

  const onRestoreClick = () => {
    const res = dataRegistry.restoreUnsavedBackup();
    sync();
    if (typeof onRestored === 'function') onRestored('restore', res);
  };
  const onDiscardClick = () => {
    const res = dataRegistry.discardUnsavedBackup();
    sync();
    if (typeof onRestored === 'function') onRestored('discard', res);
  };

  restoreBtn?.addEventListener('click', onRestoreClick);
  discardBtn?.addEventListener('click', onDiscardClick);

  const unsubPersist = dataRegistry.onPersistStatusChange(() => sync());
  const unsubReg = dataRegistry.subscribe(() => sync());

  sync();

  if (typeof window !== 'undefined' && /^https?:/i.test(String(window.location?.protocol || ''))) {
    dataRegistry.checkEndpointWritable().then(() => sync()).catch(() => {});
  }

  return {
    sync,
    destroy() {
      unsubPersist?.();
      unsubReg?.();
      restoreBtn?.removeEventListener('click', onRestoreClick);
      discardBtn?.removeEventListener('click', onDiscardClick);
    }
  };
}
