import {
  canvasSize,
  linkPath,
  MAX_TITLE,
  NODE_HEIGHT,
  NODE_WIDTH,
  nodeTextLines,
  type Diagram,
} from './diagram';

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};

function escapeXml(text: string) {
  // Strip code points that XML 1.0 forbids, then escape every markup character.
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

export function diagramFileName(title: string) {
  const safe = (title.trim() || '未命名架构图')
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '_')
    .slice(0, MAX_TITLE);
  return `架构图-${safe}.svg`;
}

/**
 * Produces one self-contained SVG document. Every user-supplied value is
 * escaped and no external font, image or style is referenced.
 */
export function diagramSvg(diagram: Diagram) {
  const bounds = canvasSize(diagram.nodes);
  const byId = new Map(diagram.nodes.map((node) => [node.id, node]));

  const wires = diagram.links
    .map((link) => {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      if (!from || !to) return '';
      return `  <path d="${linkPath(from, to)}" fill="none" stroke="#5b747c" stroke-width="1.6" marker-end="url(#diagram-arrow)"/>`;
    })
    .filter(Boolean)
    .join('\n');

  const nodeMarkup = diagram.nodes
    .map((node) => {
      const lines = nodeTextLines(node.label);
      const startY = NODE_HEIGHT / 2 - ((lines.length - 1) * 16) / 2;
      const text = lines
        .map(
          (line, index) =>
            `<tspan x="${node.x + NODE_WIDTH / 2}" y="${startY + index * 16}">${escapeXml(line)}</tspan>`,
        )
        .join('');
      return `  <g>
    <rect x="${node.x}" y="${node.y}" width="${NODE_WIDTH}" height="${NODE_HEIGHT}" rx="10" fill="#ffffff" stroke="#48636c" stroke-width="1.5"/>
    <path d="M ${node.x + 12} ${node.y + 1.5} H ${node.x + NODE_WIDTH - 12}" stroke="#b45309" stroke-width="3" stroke-linecap="round"/>
    <text x="${node.x + NODE_WIDTH / 2}" y="${node.y}" text-anchor="middle" font-size="13" font-weight="600" fill="#1b2a31">${text}</text>
  </g>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="0 0 ${bounds.width} ${bounds.height}" role="img" aria-labelledby="diagram-title">
  <title id="diagram-title">${escapeXml(diagram.title)}</title>
  <desc>架构流程图，共 ${diagram.nodes.length} 个节点、${diagram.links.length} 条连线。</desc>
  <defs>
    <pattern id="diagram-grid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#e3ecee" stroke-width="1"/>
    </pattern>
    <marker id="diagram-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 Z" fill="#5b747c"/>
    </marker>
  </defs>
  <rect width="100%" height="100%" fill="#fbfdfd"/>
  <rect width="100%" height="100%" fill="url(#diagram-grid)"/>
  <g font-family="'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif">
${wires}
${nodeMarkup}
  </g>
</svg>
`;
}
