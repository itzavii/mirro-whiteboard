import type { BoardObject } from '@mirro/shared';
import { jsPDF } from 'jspdf';
import { getConnectorEndpoints, getObjectBounds } from './geometry';
import { drawObject } from './renderer';

function computeBoardExportBox(objects: BoardObject[]) {
  const objectsById = new Map<string, BoardObject>();
  for (const obj of objects) objectsById.set(obj.id, obj);

  if (objects.length === 0) {
    return {
      objectsById,
      minX: 0,
      minY: 0,
      width: 800,
      height: 600,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const obj of objects) {
    const b = getObjectBounds(obj, objectsById);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y - (obj.type === 'frame' ? 32 : 0));
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }

  const padding = 48;
  return {
    objectsById,
    minX: minX - padding,
    minY: minY - padding,
    width: Math.max(200, maxX - minX + padding * 2),
    height: Math.max(200, maxY - minY + padding * 2),
  };
}

function renderOffscreenCanvas(objects: BoardObject[]): {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
} {
  const { objectsById, minX, minY, width, height } =
    computeBoardExportBox(objects);

  const maxDim = 4096;
  const scale = Math.min(2, maxDim / Math.max(width, height));
  const pixelW = Math.max(1, Math.round(width * scale));
  const pixelH = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = pixelW;
  canvas.height = pixelH;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, pixelW, pixelH);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(-minX, -minY);

  const frames = objects.filter((o) => o.type === 'frame');
  const connectors = objects.filter((o) => o.type === 'connector');
  const others = objects.filter(
    (o) => o.type !== 'frame' && o.type !== 'connector',
  );

  for (const f of frames) drawObject(ctx, f, objectsById);
  for (const c of connectors) drawObject(ctx, c, objectsById);
  for (const o of others) drawObject(ctx, o, objectsById);
  ctx.restore();

  return { canvas, width, height };
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'mirro-board'
  );
}

export function exportBoardAsPng(objects: BoardObject[], title: string): void {
  const { canvas } = renderOffscreenCanvas(objects);
  canvas.toBlob((blob) => {
    if (blob) triggerDownload(blob, `${slugify(title)}.png`);
  }, 'image/png');
}

export function exportBoardAsPdf(objects: BoardObject[], title: string): void {
  const { canvas, width, height } = renderOffscreenCanvas(objects);
  const imgData = canvas.toDataURL('image/png');
  const orientation = width >= height ? 'landscape' : 'portrait';
  const pdf = new jsPDF({
    orientation,
    unit: 'px',
    format: [width, height],
  });
  pdf.addImage(imgData, 'PNG', 0, 0, width, height);
  pdf.save(`${slugify(title)}.pdf`);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function exportBoardAsSvg(objects: BoardObject[], title: string): void {
  const { objectsById, minX, minY, width, height } =
    computeBoardExportBox(objects);

  const ordered = [
    ...objects.filter((o) => o.type === 'frame'),
    ...objects.filter((o) => o.type === 'connector'),
    ...objects.filter((o) => o.type !== 'frame' && o.type !== 'connector'),
  ];

  const elements: string[] = [];

  for (const obj of ordered) {
    const fill = obj.fill ?? obj.color ?? '#FEF08A';
    const stroke = obj.stroke ?? '#334155';
    const sw = obj.strokeWidth ?? 1.5;

    if (obj.type === 'frame') {
      const frameTitle = escapeXml(obj.title ?? (obj.text || 'Frame'));
      elements.push(
        `<g>` +
          `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="8" fill="${escapeXml(obj.fill ?? 'rgba(241,245,249,0.55)')}" stroke="${escapeXml(obj.stroke ?? '#94A3B8')}" stroke-width="1.5" stroke-dasharray="6 4" />` +
          `<rect x="${obj.x}" y="${obj.y - 26}" width="${Math.max(80, frameTitle.length * 8 + 20)}" height="22" rx="6" fill="#E2E8F0" />` +
          `<text x="${obj.x + 10}" y="${obj.y - 11}" font-family="Inter, sans-serif" font-size="13" font-weight="600" fill="#334155">${frameTitle}</text>` +
          `</g>`,
      );
    } else if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
      const col = escapeXml(obj.stroke ?? '#4F46E5');
      elements.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${obj.strokeWidth ?? 2.5}" stroke-linecap="round" marker-end="url(#mirro-arrow)" />`,
      );
    } else if (obj.type === 'ellipse') {
      const rx = Math.max(obj.w / 2, 1);
      const ry = Math.max(obj.h / 2, 1);
      elements.push(
        `<g>` +
          `<ellipse cx="${obj.x + rx}" cy="${obj.y + ry}" rx="${rx}" ry="${ry}" fill="${escapeXml(obj.fill ?? obj.color ?? '#FFFFFF')}" stroke="${escapeXml(stroke)}" stroke-width="${sw}" />` +
          (obj.text
            ? `<text x="${obj.x + rx}" y="${obj.y + ry}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, sans-serif" font-size="${obj.fontSize ?? 14}" fill="#0F172A">${escapeXml(obj.text)}</text>`
            : '') +
          `</g>`,
      );
    } else if (obj.type === 'text') {
      elements.push(
        `<text x="${obj.x + 8}" y="${obj.y + 22}" font-family="Inter, sans-serif" font-size="${obj.fontSize ?? 18}" font-weight="500" fill="${escapeXml(obj.stroke ?? '#0F172A')}">${escapeXml(obj.text || 'Text')}</text>`,
      );
    } else {
      const rectFill =
        obj.type === 'sticky' ? fill : (obj.fill ?? obj.color ?? '#FFFFFF');
      const rectStroke =
        obj.type === 'sticky' ? 'rgba(15,23,42,0.12)' : stroke;
      elements.push(
        `<g>` +
          `<rect x="${obj.x}" y="${obj.y}" width="${obj.w}" height="${obj.h}" rx="6" fill="${escapeXml(rectFill)}" stroke="${escapeXml(rectStroke)}" stroke-width="${sw}" />` +
          (obj.text
            ? `<text x="${obj.x + obj.w / 2}" y="${obj.y + obj.h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, sans-serif" font-size="${obj.fontSize ?? 14}" font-weight="500" fill="#0F172A">${escapeXml(obj.text)}</text>`
            : '') +
          `</g>`,
      );
    }
  }

  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" width="${Math.round(width)}" height="${Math.round(height)}">\n` +
    `  <defs>\n` +
    `    <marker id="mirro-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">\n` +
    `      <path d="M 0 1 L 10 5 L 0 9 z" fill="#4F46E5" />\n` +
    `    </marker>\n` +
    `  </defs>\n` +
    `  <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="#F8FAFC" />\n` +
    `  ${elements.join('\n  ')}\n` +
    `</svg>`;

  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${slugify(title)}.svg`);
}
