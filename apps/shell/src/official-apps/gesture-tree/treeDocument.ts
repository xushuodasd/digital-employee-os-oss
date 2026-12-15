import {
  baubleColor,
  TREE_HEIGHT,
  TREE_TIERS,
  TREE_WIDTH,
  treeTierPoints,
  type Decoration,
  type DecorationKind,
  type TreeLayout,
} from './tree';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeXml(text: string) {
  return text.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

export function treeFileName(name: string) {
  const safe = name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, 80)
    .trim();
  return `圣诞树-${safe || '未命名'}.svg`;
}

function ornamentShapes(kind: DecorationKind, color: string): string {
  switch (kind) {
    case 'bauble':
      return `<circle r="11" fill="${color}" stroke="#f6e7c8" stroke-width="1.4"/>
      <path d="M-4 -13 Q0 -16 4 -13" fill="none" stroke="#d9c089" stroke-width="3" stroke-linecap="round"/>
      <circle cx="-4" cy="-4" r="2.6" fill="#ffffff" opacity="0.55"/>`;
    case 'bell':
      return `<path d="M-10 8 L-7 -2 Q0 -13 7 -2 L10 8 Z" fill="#e3b957" stroke="#8a5a14" stroke-width="1.2" stroke-linejoin="round"/>
      <rect x="-3" y="-13" width="6" height="4" rx="2" fill="#8a5a14"/>
      <circle cy="11" r="2.4" fill="#8a5a14"/>`;
    case 'candy':
      return `<path d="M-7 13 Q-7 -8 8 -8" fill="none" stroke="#c73f4d" stroke-width="7" stroke-linecap="round"/>
      <path d="M-7 13 Q-7 -8 8 -8" fill="none" stroke="#fff4e4" stroke-width="3" stroke-dasharray="3 4" stroke-linecap="round"/>`;
    case 'snowflake':
      return `<g fill="none" stroke="#bfe6f5" stroke-width="2.2" stroke-linecap="round">
      <path d="M0 -14 V14 M-12 -7 L12 7 M-12 7 L12 -7"/>
      <path d="M-3 -9 L0 -12 L3 -9 M-3 9 L0 12 L3 9 M-9 -3 L-12 0 L-9 3 M9 -3 L12 0 L9 3"/>
      <path d="M-9 3 L-12 0 L-9 -3 M9 3 L12 0 L9 -3"/>
      </g>`;
    case 'star':
      return `<polygon points="0,-14 4,-4 15,-3 6,4 9,15 0,8 -9,15 -6,4 -15,-3 -4,-4" fill="#f1c65a" stroke="#8a5a14" stroke-width="1" stroke-linejoin="round"/>`;
    case 'gift':
      return `<path d="M0 -6 Q-10 -12 -6 -16 Q-1 -17 0 -6 Q1 -17 6 -16 Q10 -12 0 -6" fill="#e3b957"/>
      <rect x="-10" y="-6" width="20" height="17" rx="2" fill="#c94f59" stroke="#f6e7c8" stroke-width="1"/>
      <rect x="-2.4" y="-6" width="4.8" height="17" fill="#e3b957"/>
      <rect x="-10" y="-2" width="20" height="4.5" fill="#e3b957"/>`;
    case 'light':
      return `<circle r="11" fill="#ffd98a" opacity="0.24"/>
      <path d="M0 -14 Q7 -9 4 -1 Q2 4 0 5 Q-2 4 -4 -1 Q-7 -9 0 -14 Z" fill="#ffd98a" stroke="#c8942f" stroke-width="1"/>
      <rect x="-3" y="5" width="6" height="4" rx="1" fill="#6f5a2a"/>
      <path d="M0 9 V14" stroke="#6f5a2a" stroke-width="1.4" stroke-linecap="round"/>`;
    default:
      return '';
  }
}

function decorationMarkup(decoration: Decoration) {
  const x = ((decoration.x / 1000) * TREE_WIDTH).toFixed(2);
  const y = ((decoration.y / 1000) * TREE_HEIGHT).toFixed(2);
  return `<g transform="translate(${x} ${y})" data-kind="${decoration.kind}" data-decoration="${escapeXml(
    decoration.id,
  )}">${ornamentShapes(decoration.kind, baubleColor(decoration))}</g>`;
}

function snowMarkup() {
  return Array.from({ length: 28 }, (_, index) => {
    const x = ((index * 73) % 400) + 10;
    const y = ((index * 97) % 500) + 18;
    const radius = index % 3 === 0 ? '1.6' : '1';
    const opacity = (0.16 + (index % 5) * 0.05).toFixed(2);
    return `<circle cx="${x}" cy="${y}" r="${radius}" fill="#e9f6ef" opacity="${opacity}"/>`;
  }).join('');
}

const tiers = [...TREE_TIERS]
  .reverse()
  .map(
    (tier) =>
      `<polygon points="${treeTierPoints(tier)}" fill="url(#tree-canopy)" stroke="#8fcbb0" stroke-opacity="0.35" stroke-width="1.4"/>`,
  )
  .join('\n    ');

/**
 * Standalone, self-contained SVG of the saved layout. The same geometry and
 * ornament shapes are used by the live React canvas.
 */
export function treeDocument(layout: TreeLayout) {
  const name = escapeXml(layout.name);
  const decorations = layout.items.map(decorationMarkup).join('\n    ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${TREE_WIDTH} ${TREE_HEIGHT}" width="840" height="1120" role="img" aria-labelledby="tree-title tree-desc">
  <title id="tree-title">${name}</title>
  <desc id="tree-desc">由七曜 OS 手势交互圣诞树保存的布局，共 ${layout.items.length} 件挂饰。</desc>
  <defs>
    <linearGradient id="tree-canopy" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2f8a66"/>
      <stop offset="1" stop-color="#0c3a2c"/>
    </linearGradient>
    <radialGradient id="tree-sky" cx="0.5" cy="0.35" r="0.75">
      <stop offset="0" stop-color="#17453a"/>
      <stop offset="1" stop-color="#071714"/>
    </radialGradient>
    <linearGradient id="tree-trunk" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#543a23"/>
      <stop offset="1" stop-color="#7a5735"/>
    </linearGradient>
  </defs>
  <rect width="${TREE_WIDTH}" height="${TREE_HEIGHT}" rx="24" fill="url(#tree-sky)"/>
  <g>${snowMarkup()}</g>
  <ellipse cx="210" cy="500" rx="168" ry="27" fill="#d9efe4" opacity="0.07"/>
  <rect x="192" y="436" width="36" height="62" rx="8" fill="url(#tree-trunk)"/>
  <g>
    ${tiers}
  </g>
  <path d="M210 76 C160 120 260 160 210 205 C150 260 270 300 210 355 C145 410 275 430 210 465" fill="none" stroke="#f0cf7b" stroke-opacity="0.45" stroke-width="2" stroke-dasharray="1 12" stroke-linecap="round"/>
  <g>
    ${decorations}
  </g>
  <text x="210" y="538" text-anchor="middle" fill="#f2efe4" font-family="'Microsoft YaHei UI','PingFang SC',sans-serif" font-size="18" font-weight="600">${name}</text>
  <text x="210" y="554" text-anchor="middle" fill="#9db8ae" font-family="'Microsoft YaHei UI','PingFang SC',sans-serif" font-size="9" letter-spacing="1.5">七曜 OS · 手势交互圣诞树</text>
</svg>
`;
}
