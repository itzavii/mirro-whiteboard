import * as Y from 'yjs';

export type TemplateId = 'sprint-retro' | 'user-journey';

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

export function insertBoardTemplate(
  doc: Y.Doc,
  template: TemplateId,
  originPoint: { x: number; y: number },
): void {
  const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
  const now = new Date().toISOString();
  const ox = Math.round(originPoint.x);
  const oy = Math.round(originPoint.y);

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
}
