import * as Y from 'yjs';

export type TemplateId = 'sprint-retro' | 'user-journey';

export interface WorldBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface TemplateItem {
  id?: string;
  type: 'sticky' | 'rect' | 'ellipse' | 'text' | 'connector' | 'frame';
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  title?: string;
  color?: string;
  fill?: string;
  stroke?: string;
  fromId?: string;
  toId?: string;
}

function addItemToYDoc(
  objectsMap: Y.Map<Y.Map<unknown>>,
  item: TemplateItem,
  now: string,
): string {
  const id = item.id ?? crypto.randomUUID();
  const yObj = new Y.Map<unknown>();
  yObj.set('id', id);
  yObj.set('type', item.type);
  yObj.set('x', item.x);
  yObj.set('y', item.y);
  yObj.set('w', item.w);
  yObj.set('h', item.h);
  yObj.set('text', item.text ?? '');
  if (item.title !== undefined) yObj.set('title', item.title);
  if (item.color !== undefined) yObj.set('color', item.color);
  if (item.fill !== undefined) yObj.set('fill', item.fill);
  if (item.stroke !== undefined) yObj.set('stroke', item.stroke);
  if (item.fromId !== undefined) yObj.set('fromId', item.fromId);
  if (item.toId !== undefined) yObj.set('toId', item.toId);
  yObj.set('createdAt', now);
  yObj.set('updatedAt', now);
  objectsMap.set(id, yObj);
  return id;
}

function computeNonOverlappingOrigin(
  objectsMap: Y.Map<Y.Map<unknown>>,
  desiredCenter: { x: number; y: number },
  templateW: number,
  templateH: number,
): { ox: number; oy: number } {
  const candMinX = Math.round(desiredCenter.x - templateW / 2);
  const candMinY = Math.round(desiredCenter.y - templateH / 2);
  const candMaxX = candMinX + templateW;
  const candMaxY = candMinY + templateH;

  let hasCollision = false;
  let globalMaxX = -Infinity;
  let globalMinY = Infinity;

  objectsMap.forEach((yObj) => {
    const type = yObj.get('type');
    if (type === 'connector') return;
    const x = Number(yObj.get('x') ?? 0);
    const y = Number(yObj.get('y') ?? 0);
    const w = Number(yObj.get('w') ?? 180);
    const h = Number(yObj.get('h') ?? 120);

    globalMaxX = Math.max(globalMaxX, x + w);
    globalMinY = Math.min(globalMinY, y);

    if (
      candMinX - 40 < x + w &&
      candMaxX + 40 > x &&
      candMinY - 40 < y + h &&
      candMaxY + 40 > y
    ) {
      hasCollision = true;
    }
  });

  if (!hasCollision || !Number.isFinite(globalMaxX)) {
    return { ox: Math.round(desiredCenter.x), oy: Math.round(desiredCenter.y) };
  }

  // Place cleanly to the right of existing board bounding box
  const shiftedMinX = Math.round(globalMaxX + 140);
  const shiftedMinY = Number.isFinite(globalMinY)
    ? Math.round(globalMinY)
    : candMinY;
  return {
    ox: shiftedMinX + Math.round(templateW / 2),
    oy: shiftedMinY + Math.round(templateH / 2),
  };
}

export function insertBoardTemplate(
  doc: Y.Doc,
  template: TemplateId,
  originPoint: { x: number; y: number },
): WorldBox {
  const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
  const now = new Date().toISOString();

  const dims =
    template === 'sprint-retro'
      ? { w: 1020, h: 440 }
      : { w: 1040, h: 260 };

  const { ox, oy } = computeNonOverlappingOrigin(
    objectsMap,
    originPoint,
    dims.w,
    dims.h,
  );

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const track = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };

  doc.transact(() => {
    if (template === 'sprint-retro') {
      const columns = [
        {
          title: 'Went Well',
          color: '#BBF7D0',
          notes: [
            'Yjs CRDT sync stayed conflict-free',
            'Viewport culling kept 60fps smooth',
          ],
        },
        {
          title: 'To Improve',
          color: '#FECACA',
          notes: [
            'Tighten mobile touch gestures',
            'Add keyboard shortcut cheatsheet',
          ],
        },
        {
          title: 'Action Items',
          color: '#BAE6FD',
          notes: [
            'Run 2,000-object load benchmark',
            'Ship AI Facilitator clustering',
          ],
        },
      ];

      columns.forEach((col, idx) => {
        const fx = ox - 510 + idx * 350;
        const fy = oy - 220;
        track(fx, fy - 28, 320, 468);
        addItemToYDoc(
          objectsMap,
          {
            type: 'frame',
            x: fx,
            y: fy,
            w: 320,
            h: 440,
            title: col.title,
          },
          now,
        );

        col.notes.forEach((note, nIdx) => {
          addItemToYDoc(
            objectsMap,
            {
              type: 'sticky',
              x: fx + 35,
              y: fy + 35 + nIdx * 185,
              w: 250,
              h: 155,
              text: note,
              color: col.color,
            },
            now,
          );
        });
      });
      return;
    }

    // User Journey template
    const stages = [
      { label: '1. Awareness', fill: '#EEF2FF', sticky: 'Finds share link or demo' },
      { label: '2. Onboarding', fill: '#ECFEFF', sticky: 'Joins board via RBAC role' },
      { label: '3. Core Usage', fill: '#F0FDF4', sticky: 'Co-edits stickies & diagrams' },
      { label: '4. Retention', fill: '#FEFCE8', sticky: 'Mentions & exports PDF/PNG' },
    ];

    const stageIds: string[] = [];
    stages.forEach((stage, idx) => {
      const sx = ox - 520 + idx * 280;
      const sy = oy - 130;
      track(sx, sy, 200, 260);
      const stageId = addItemToYDoc(
        objectsMap,
        {
          type: 'rect',
          x: sx,
          y: sy,
          w: 200,
          h: 90,
          text: stage.label,
          fill: stage.fill,
          stroke: '#4F46E5',
        },
        now,
      );
      stageIds.push(stageId);

      addItemToYDoc(
        objectsMap,
        {
          type: 'sticky',
          x: sx + 10,
          y: sy + 130,
          w: 180,
          h: 130,
          text: stage.sticky,
          color: '#FEF08A',
        },
        now,
      );
    });

    for (let i = 0; i < stageIds.length - 1; i += 1) {
      addItemToYDoc(
        objectsMap,
        {
          type: 'connector',
          x: 0,
          y: 0,
          w: 0,
          h: 0,
          fromId: stageIds[i],
          toId: stageIds[i + 1],
          stroke: '#4F46E5',
        },
        now,
      );
    }
  }, 'local-user');

  return { minX, minY, maxX, maxY };
}
