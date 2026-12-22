import type { BoardObject } from '@mirro/shared';
import type { Camera, ResizeHandle } from './types';

export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function screenToWorld(
  sx: number,
  sy: number,
  camera: Camera,
): { x: number; y: number } {
  return {
    x: (sx - camera.panX) / camera.zoom,
    y: (sy - camera.panY) / camera.zoom,
  };
}

export function worldToScreen(
  wx: number,
  wy: number,
  camera: Camera,
): { x: number; y: number } {
  return {
    x: wx * camera.zoom + camera.panX,
    y: wy * camera.zoom + camera.panY,
  };
}

export function getVisibleWorldBounds(
  width: number,
  height: number,
  camera: Camera,
): Bounds {
  const topLeft = screenToWorld(0, 0, camera);
  const bottomRight = screenToWorld(width, height, camera);
  return {
    x: topLeft.x,
    y: topLeft.y,
    w: bottomRight.x - topLeft.x,
    h: bottomRight.y - topLeft.y,
  };
}

export function rectsIntersect(a: Bounds, b: Bounds): boolean {
  return (
    a.x <= b.x + b.w &&
    a.x + a.w >= b.x &&
    a.y <= b.y + b.h &&
    a.y + a.h >= b.y
  );
}

export function getConnectorEndpoints(
  obj: BoardObject,
  objectsById: Map<string, BoardObject>,
): { x1: number; y1: number; x2: number; y2: number } {
  const fromObj = obj.fromId ? objectsById.get(obj.fromId) : undefined;
  const toObj = obj.toId ? objectsById.get(obj.toId) : undefined;

  const x1 = fromObj ? fromObj.x + fromObj.w / 2 : obj.x;
  const y1 = fromObj ? fromObj.y + fromObj.h / 2 : obj.y;
  const x2 = toObj ? toObj.x + toObj.w / 2 : obj.x + obj.w;
  const y2 = toObj ? toObj.y + toObj.h / 2 : obj.y + obj.h;

  return { x1, y1, x2, y2 };
}

export function getObjectBounds(
  obj: BoardObject,
  objectsById: Map<string, BoardObject>,
): Bounds {
  if (obj.type === 'connector') {
    const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
    const minX = Math.min(x1, x2);
    const minY = Math.min(y1, y2);
    return {
      x: minX,
      y: minY,
      w: Math.max(Math.abs(x2 - x1), 8),
      h: Math.max(Math.abs(y2 - y1), 8),
    };
  }

  return {
    x: obj.x,
    y: obj.y,
    w: obj.w,
    h: obj.h,
  };
}

export function getResizeHandles(
  bounds: Bounds,
): Record<ResizeHandle, { x: number; y: number }> {
  const { x, y, w, h } = bounds;
  return {
    nw: { x, y },
    n: { x: x + w / 2, y },
    ne: { x: x + w, y },
    e: { x: x + w, y: y + h / 2 },
    se: { x: x + w, y: y + h },
    s: { x: x + w / 2, y: y + h },
    sw: { x, y: y + h },
    w: { x, y: y + h / 2 },
  };
}

export function hitTestResizeHandle(
  wx: number,
  wy: number,
  bounds: Bounds,
  zoom: number,
): ResizeHandle | null {
  const handles = getResizeHandles(bounds);
  const hitRadius = 7 / zoom;
  for (const [key, pt] of Object.entries(handles) as Array<
    [ResizeHandle, { x: number; y: number }]
  >) {
    if (Math.abs(wx - pt.x) <= hitRadius && Math.abs(wy - pt.y) <= hitRadius) {
      return key;
    }
  }
  return null;
}

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestObject(
  wx: number,
  wy: number,
  objects: BoardObject[],
  objectsById: Map<string, BoardObject>,
  zoom: number,
): BoardObject | null {
  // Non-frames first (reverse order so top-most wins), then frames
  const nonFrames = objects.filter((o) => o.type !== 'frame').reverse();
  const frames = objects.filter((o) => o.type === 'frame').reverse();

  for (const obj of [...nonFrames, ...frames]) {
    if (obj.type === 'connector') {
      const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, objectsById);
      if (distToSegment(wx, wy, x1, y1, x2, y2) <= 8 / zoom) {
        return obj;
      }
      continue;
    }

    if (obj.type === 'ellipse') {
      const rx = Math.max(obj.w / 2, 1);
      const ry = Math.max(obj.h / 2, 1);
      const cx = obj.x + rx;
      const cy = obj.y + ry;
      const norm =
        ((wx - cx) * (wx - cx)) / (rx * rx) +
        ((wy - cy) * (wy - cy)) / (ry * ry);
      if (norm <= 1.05) {
        return obj;
      }
      continue;
    }

    if (
      wx >= obj.x &&
      wx <= obj.x + obj.w &&
      wy >= obj.y &&
      wy <= obj.y + obj.h
    ) {
      return obj;
    }
  }

  return null;
}
