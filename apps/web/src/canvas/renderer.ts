import type { BoardObject } from '@mirro/shared';
import {
  getConnectorEndpoints,
  getObjectBounds,
  getResizeHandles,
  getVisibleWorldBounds,
  rectsIntersect,
  worldToScreen,
} from './geometry';
import type { AwarenessState, Camera } from './types';

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  maxH: number,
  fontSize: number,
  align: CanvasTextAlign,
  color: string,
) {
  if (!text) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.font = `500 ${fontSize}px Inter, system-ui, -apple-system, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';

  ctx.beginPath();
  ctx.rect(x, y, maxW, maxH);
  ctx.clip();

  const lineHeight = fontSize * 1.35;
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(' ');
    let currentLine = '';
    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(testLine).width > maxW - 12 && currentLine) {
        lines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }
    lines.push(currentLine);
  }

  const totalHeight = lines.length * lineHeight;
  let startY = y + Math.max(8, (maxH - totalHeight) / 2);
  if (align === 'left') {
    startY = y + 10;
  }

  const drawX = align === 'center' ? x + maxW / 2 : x + 8;
  for (let i = 0; i < lines.length; i += 1) {
    const ly = startY + i * lineHeight;
    if (ly > y + maxH) break;
    ctx.fillText(lines[i], drawX, ly);
  }
  ctx.restore();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  camera: Camera,
) {
  const stepWorld = camera.zoom < 0.35 ? 160 : camera.zoom < 0.7 ? 80 : 40;
  const visible = getVisibleWorldBounds(width, height, camera);
  const startX = Math.floor(visible.x / stepWorld) * stepWorld;
  const startY = Math.floor(visible.y / stepWorld) * stepWorld;

  ctx.fillStyle = '#CBD5E1';
  const dotSize = Math.max(1, Math.min(2, 1.5 * camera.zoom));

  for (let wx = startX; wx <= visible.x + visible.w; wx += stepWorld) {
    for (let wy = startY; wy <= visible.y + visible.h; wy += stepWorld) {
      const pt = worldToScreen(wx, wy, camera);
      ctx.fillRect(pt.x - dotSize / 2, pt.y - dotSize / 2, dotSize, dotSize);
    }
  }
}

export function drawObject(
  ctx: CanvasRenderingContext2D,
  obj: BoardObject,
  objectsById: Map<string, BoardObject>,
) {
  const fill = obj.fill ?? obj.color ?? '#FEF08A';
  const stroke = obj.stroke ?? '#334155';
  const strokeWidth = obj.strokeWidth ?? 1.5;

  if (obj.type === 'frame') {
    ctx.save();
    ctx.fillStyle = obj.fill ?? 'rgba(241, 245, 249, 0.55)';
    ctx.strokeStyle = obj.stroke ?? '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.roundRect(obj.x, obj.y, obj.w, obj.h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    // Frame title label
    const title = obj.title ?? (obj.text || 'Frame');
    ctx.font = '600 13px Inter, system-ui, sans-serif';
    const textW = Math.min(obj.w, ctx.measureText(title).width + 20);
    ctx.fillStyle = '#E2E8F0';
    ctx.beginPath();
    ctx.roundRect(obj.x, obj.y - 26, Math.max(64, textW), 22, 6);
    ctx.fill();
    ctx.fillStyle = '#334155';
    ctx.textBaseline = 'middle';
    ctx.fillText(title, obj.x + 10, obj.y - 15);
    ctx.restore();
    return;
  }

  if (obj.type === 'sticky') {
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(obj.x, obj.y, obj.w, obj.h, 6);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
    ctx.lineWidth = 1;
    ctx.strokeRect(obj.x, obj.y, obj.w, obj.h);

    drawWrappedText(
      ctx,
      obj.text ?? '',
      obj.x + 6,
      obj.y + 6,
      Math.max(10, obj.w - 12),
      Math.max(10, obj.h - 12),
      obj.fontSize ?? 15,
      'center',
      '#1E293B',
    );
    return;
  }

  if (obj.type === 'rect') {
    ctx.save();
    ctx.fillStyle = obj.fill ?? obj.color ?? '#FFFFFF';
    ctx.strokeStyle = stroke;
    ctx.lineWidth = strokeWidth;
    ctx.beginPath();
    ctx.roundRect(obj.x, obj.y, obj.w, obj.h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    drawWrappedText(
      ctx,
      obj.text ?? '',
      obj.x + 6,
      obj.y + 6,
      Math.max(10, obj.w - 12),
      Math.max(10, obj.h - 12),
      obj.fontSize ?? 14,
      'center',
      '#0F172A',
    );
    return;
  }

  if (obj.type === 'ellipse') {
    const rx = Math.max(obj.w / 2, 1);
    const ry = Math.max(obj.h / 2, 1);
    ctx.save();
    ctx.fillStyle = obj.fill ?? obj.color ?? '#FFFFFF';
    ctx.strokeStyle = stroke;
    ctx.lineWidth = strokeWidth;
    ctx.beginPath();
    ctx.ellipse(obj.x + rx, obj.y + ry, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    drawWrappedText(
      ctx,
      obj.text ?? '',
      obj.x + obj.w * 0.15,
      obj.y + obj.h * 0.15,
      Math.max(10, obj.w * 0.7),
      Math.max(10, obj.h * 0.7),
      obj.fontSize ?? 14,
      'center',
      '#0F172A',
    );
    return;
  }

  if (obj.type === 'text') {
    drawWrappedText(
      ctx,
      obj.text || 'Text',
      obj.x,
      obj.y,
      Math.max(20, obj.w),
      Math.max(20, obj.h),
      obj.fontSize ?? 18,
      'left',
      obj.stroke ?? '#0F172A',
    );
    return;
  }

  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 12;

    ctx.save();
    ctx.strokeStyle = obj.stroke ?? '#4F46E5';
    ctx.fillStyle = obj.stroke ?? '#4F46E5';
    ctx.lineWidth = obj.strokeWidth ?? 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    // Arrowhead
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(
      x2 - headLen * Math.cos(angle - Math.PI / 6),
      y2 - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      x2 - headLen * Math.cos(angle + Math.PI / 6),
      y2 - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

export interface RenderParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
  camera: Camera;
  objects: BoardObject[];
  objectsById: Map<string, BoardObject>;
  selectedIds: string[];
  marqueeRect?: { x: number; y: number; w: number; h: number } | null;
  remoteAwareness: AwarenessState[];
  unresolvedCommentCounts?: Map<string, number>;
}

export function renderCanvas({
  ctx,
  width,
  height,
  dpr,
  camera,
  objects,
  objectsById,
  selectedIds,
  marqueeRect,
  remoteAwareness,
  unresolvedCommentCounts,
}: RenderParams): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, width, height);

  drawGrid(ctx, width, height, camera);

  // Viewport culling in world coordinates with margin for shadows & frame labels
  const visible = getVisibleWorldBounds(width, height, camera);
  const cullPadding = 60 / camera.zoom;
  const paddedVisible = {
    x: visible.x - cullPadding,
    y: visible.y - cullPadding,
    w: visible.w + cullPadding * 2,
    h: visible.h + cullPadding * 2,
  };

  const visibleObjects = objects.filter((obj) => {
    const b = getObjectBounds(obj, objectsById);
    return rectsIntersect(b, paddedVisible);
  });

  // Render in world transform
  ctx.save();
  ctx.translate(camera.panX, camera.panY);
  ctx.scale(camera.zoom, camera.zoom);

  const frames = visibleObjects.filter((o) => o.type === 'frame');
  const connectors = visibleObjects.filter((o) => o.type === 'connector');
  const others = visibleObjects.filter(
    (o) => o.type !== 'frame' && o.type !== 'connector',
  );

  for (const frame of frames) drawObject(ctx, frame, objectsById);
  for (const conn of connectors) drawObject(ctx, conn, objectsById);
  for (const obj of others) drawObject(ctx, obj, objectsById);
  ctx.restore();

  // Render unresolved comment badges in screen space
  if (unresolvedCommentCounts && unresolvedCommentCounts.size > 0) {
    for (const obj of visibleObjects) {
      const count = unresolvedCommentCounts.get(obj.id) ?? 0;
      if (count <= 0) continue;
      const b = getObjectBounds(obj, objectsById);
      const badgePt = worldToScreen(b.x + b.w, b.y, camera);
      const label = String(count);
      ctx.save();
      ctx.fillStyle = '#4F46E5';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(badgePt.x - 12, badgePt.y - 10, 22, 20, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, badgePt.x - 1, badgePt.y);
      ctx.restore();
    }
  }

  // Render selection boxes (+ 8 resize handles on single selection)
  for (const selId of selectedIds) {
    const selected = objectsById.get(selId);
    if (!selected) continue;
    const b = getObjectBounds(selected, objectsById);
    const tl = worldToScreen(b.x, b.y, camera);
    const br = worldToScreen(b.x + b.w, b.y + b.h, camera);

    ctx.save();
    ctx.strokeStyle = '#4F46E5';
    ctx.lineWidth = selectedIds.length > 1 ? 1.5 : 1.75;
    ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);

    if (selectedIds.length === 1 && selected.type !== 'connector') {
      const handles = getResizeHandles(b);
      for (const pt of Object.values(handles)) {
        const spt = worldToScreen(pt.x, pt.y, camera);
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#4F46E5';
        ctx.lineWidth = 1.5;
        ctx.fillRect(spt.x - 4.5, spt.y - 4.5, 9, 9);
        ctx.strokeRect(spt.x - 4.5, spt.y - 4.5, 9, 9);
      }
    }
    ctx.restore();
  }

  // Render drag-marquee selection rectangle
  if (marqueeRect) {
    const tl = worldToScreen(marqueeRect.x, marqueeRect.y, camera);
    const br = worldToScreen(
      marqueeRect.x + marqueeRect.w,
      marqueeRect.y + marqueeRect.h,
      camera,
    );
    ctx.save();
    ctx.fillStyle = 'rgba(79, 70, 229, 0.1)';
    ctx.strokeStyle = '#4F46E5';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 3]);
    ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
    ctx.restore();
  }

  // Render remote Awareness cursors in screen space
  for (const state of remoteAwareness) {
    if (!state.cursor || !state.user) continue;
    const spt = worldToScreen(state.cursor.x, state.cursor.y, camera);
    if (spt.x < -40 || spt.y < -40 || spt.x > width + 40 || spt.y > height + 40) {
      continue;
    }

    const color = state.user.color || '#4F46E5';
    ctx.save();
    ctx.translate(spt.x, spt.y);

    // Cursor arrow
    ctx.fillStyle = color;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 16);
    ctx.lineTo(4.5, 12.5);
    ctx.lineTo(11, 12.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Name pill
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    const label = state.user.name || 'Collaborator';
    const labelW = ctx.measureText(label).width + 14;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(10, 14, labelW, 20, 10);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 17, 24);
    ctx.restore();
  }
}
