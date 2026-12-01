/** Optional small pictures (category / building / upgrade icons) are stored in the data as `data:image/...` strings. */
export const ICON_MAX_CHARS = 200000;

export function isIconData(v) {
  return typeof v === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);/.test(v) && v.length <= ICON_MAX_CHARS;
}
