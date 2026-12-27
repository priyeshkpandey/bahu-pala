/**
 * README badge: a static, identical-for-everyone SVG ("PR Risk Gate | monitored"). It never encodes a repo, owner or
 * score, so serving it reveals nothing about who embeds it; we only count aggregate impressions (`badge_view`).
 */
const LABEL = 'PR Risk Gate';
const MESSAGE = 'monitored';
const CHAR_W = 6.6; // approximate width of one 11px Verdana/DejaVu glyph
const PAD = 10;

export function renderBadge(): string {
  const lw = Math.round(LABEL.length * CHAR_W + PAD);
  const mw = Math.round(MESSAGE.length * CHAR_W + PAD);
  const w = lw + mw;
  const text = `${LABEL}: ${MESSAGE}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${text}"><title>${text}</title><linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient><clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath><g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${mw}" height="20" fill="#1f7a3a"/><rect width="${w}" height="20" fill="url(#s)"/></g><g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11"><text x="${lw / 2}" y="14">${LABEL}</text><text x="${lw + mw / 2}" y="14">${MESSAGE}</text></g></svg>`;
}
