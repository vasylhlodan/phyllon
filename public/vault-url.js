// Where an image URL in a note comes from. Shared by the page and by the PDF export (no dependencies).
//
// Web and data: URLs are used as they are; anything else is a path inside the vault (relative to the note's folder, or
// to the vault root when it starts with "/"), served by /vault-file/. Returns null when it cannot be shown (outside the
// vault, or not a plain path).
export function vaultImageUrl(href, folder = '') {
  href = String(href || '').trim();
  if (/^(https?:\/\/|data:image\/(png|jpe?g|gif|webp|avif);)/i.test(href)) return href;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  let rel = href.split(/[?#]/)[0];
  try { rel = decodeURIComponent(rel); } catch { return null; }
  const parts = (rel.startsWith('/') ? [] : String(folder || '').split('/').filter(Boolean));
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); } else parts.push(seg);
  }
  if (!parts.length) return null;
  return '/vault-file/' + parts.map(encodeURIComponent).join('/');
}

/** "![diagram|300](x.png)": the alt text may end in |width (pixels), the way other note apps do it. */
export function splitAlt(alt) {
  const m = /^(.*?)\s*\|\s*(\d{2,4})$/.exec(String(alt || ''));
  return m ? { alt: m[1], width: Number(m[2]) } : { alt: String(alt || ''), width: null };
}
