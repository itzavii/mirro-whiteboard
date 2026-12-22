import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardObject, BoardObjectType } from '@mirro/shared';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import {
  getObjectBounds,
  hitTestObject,
  hitTestResizeHandle,
  rectsIntersect,
  screenToWorld,
  worldToScreen,
} from './geometry';
import { renderCanvas } from './renderer';
import {
  AwarenessState,
  Camera,
  COLOR_PALETTE,
  ResizeHandle,
  ToolType,
} from './types';

const LOCAL_ORIGIN = 'local-user';

interface WhiteboardCanvasProps {
  doc: Y.Doc;
  awareness: Awareness;
  canEdit: boolean;
  tool: ToolType;
  onToolChange: (tool: ToolType) => void;
  camera: Camera;
  onCameraChange: (camera: Camera) => void;
  unresolvedCommentCounts?: Map<string, number>;
  onSelectionChange?: (selectedIds: string[]) => void;
}

type DragState =
  | { kind: 'none' }
  | { kind: 'pan'; startScreenX: number; startScreenY: number; startPanX: number; startPanY: number }
  | {
      kind: 'move';
      startWorldX: number;
      startWorldY: number;
      initialPositions: Array<{ id: string; x: number; y: number }>;
    }
  | {
      kind: 'marquee';
      startWorldX: number;
      startWorldY: number;
      currWorldX: number;
      currWorldY: number;
    }
  | {
      kind: 'resize';
      objectId: string;
      handle: ResizeHandle;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      origW: number;
      origH: number;
    }
  | {
      kind: 'create';
      objectId: string;
      objectType: BoardObjectType;
      startX: number;
      startY: number;
      moved: boolean;
    };

export const WhiteboardCanvas: React.FC<WhiteboardCanvasProps> = ({
  doc,
  awareness,
  canEdit,
  tool,
  onToolChange,
  camera,
  onCameraChange,
  unresolvedCommentCounts,
  onSelectionChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [spacePressed, setSpacePressed] = useState(false);

  const objectsRef = useRef<BoardObject[]>([]);
  const objectsByIdRef = useRef<Map<string, BoardObject>>(new Map());
  const awarenessRef = useRef<AwarenessState[]>([]);
  const dragRef = useRef<DragState>({ kind: 'none' });
  const marqueeRectRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const commentCountsRef = useRef(unresolvedCommentCounts);
  commentCountsRef.current = unresolvedCommentCounts;

  const rafIdRef = useRef<number | null>(null);

  const scheduleDraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null;
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(rect.height * dpr));

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      renderCanvas({
        ctx,
        width: rect.width,
        height: rect.height,
        dpr,
        camera: cameraRef.current,
        objects: objectsRef.current,
        objectsById: objectsByIdRef.current,
        selectedIds: selectedIdsRef.current,
        marqueeRect: marqueeRectRef.current,
        remoteAwareness: awarenessRef.current,
        unresolvedCommentCounts: commentCountsRef.current,
      });
    });
  }, []);

  const syncObjectsFromYDoc = useCallback(() => {
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const nextList: BoardObject[] = [];
    const nextMap = new Map<string, BoardObject>();
    objectsMap.forEach((yObj) => {
      const json = yObj.toJSON() as BoardObject;
      if (json && json.id) {
        nextList.push(json);
        nextMap.set(json.id, json);
      }
    });
    objectsRef.current = nextList;
    objectsByIdRef.current = nextMap;
    if (selectedIdsRef.current.some((id) => !nextMap.has(id))) {
      setSelectedIds((prev) => prev.filter((id) => nextMap.has(id)));
    }
    scheduleDraw();
  }, [doc, scheduleDraw]);

  useEffect(() => {
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    syncObjectsFromYDoc();

    const observer = () => {
      syncObjectsFromYDoc();
    };
    objectsMap.observeDeep(observer);
    return () => {
      objectsMap.unobserveDeep(observer);
    };
  }, [doc, syncObjectsFromYDoc]);

  useEffect(() => {
    const updateAwarenessList = () => {
      const states: AwarenessState[] = [];
      awareness.getStates().forEach((val, clientId) => {
        if (clientId !== awareness.clientID) {
          states.push(val as AwarenessState);
        }
      });
      awarenessRef.current = states;
      scheduleDraw();
    };
    updateAwarenessList();
    awareness.on('change', updateAwarenessList);
    return () => {
      awareness.off('change', updateAwarenessList);
    };
  }, [awareness, scheduleDraw]);

  useEffect(() => {
    onSelectionChange?.(selectedIds);
  }, [selectedIds, onSelectionChange]);

  useEffect(() => {
    scheduleDraw();
  }, [camera, selectedIds, unresolvedCommentCounts, scheduleDraw]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => scheduleDraw());
    ro.observe(container);
    return () => {
      ro.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
    };
  }, [scheduleDraw]);

  const commitInlineText = useCallback(() => {
    if (!editingId || !canEdit) {
      setEditingId(null);
      return;
    }
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const yObj = objectsMap.get(editingId);
    if (yObj) {
      doc.transact(() => {
        const type = yObj.get('type');
        if (type === 'frame') {
          yObj.set('title', editingText);
        } else {
          yObj.set('text', editingText);
        }
        yObj.set('updatedAt', new Date().toISOString());
      }, LOCAL_ORIGIN);
    }
    setEditingId(null);
  }, [canEdit, doc, editingId, editingText]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingId) {
        if (e.key === 'Escape') {
          setEditingId(null);
        }
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        setSpacePressed(true);
        return;
      }

      if (
        (e.key === 'Delete' || e.key === 'Backspace') &&
        selectedIdsRef.current.length > 0 &&
        canEdit
      ) {
        e.preventDefault();
        const ids = [...selectedIdsRef.current];
        const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
        doc.transact(() => {
          for (const id of ids) {
            objectsMap.delete(id);
          }
        }, LOCAL_ORIGIN);
        setSelectedIds([]);
        return;
      }

      if (e.metaKey || e.ctrlKey) return;
      const shortcutMap: Record<string, ToolType> = {
        v: 'select',
        h: 'hand',
        s: 'sticky',
        r: 'rect',
        e: 'ellipse',
        t: 'text',
        c: 'connector',
        f: 'frame',
      };
      const next = shortcutMap[e.key.toLowerCase()];
      if (next) {
        if (next !== 'select' && next !== 'hand' && !canEdit) return;
        onToolChange(next);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [canEdit, doc, editingId, onToolChange]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editingId) {
      commitInlineText();
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = screenToWorld(sx, sy, camera);

    e.currentTarget.setPointerCapture(e.pointerId);

    if (e.button === 1 || spacePressed || tool === 'hand') {
      dragRef.current = {
        kind: 'pan',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        startPanX: camera.panX,
        startPanY: camera.panY,
      };
      return;
    }

    if (tool === 'select') {
      if (selectedIds.length === 1 && canEdit) {
        const currentSelected = objectsByIdRef.current.get(selectedIds[0]);
        if (currentSelected && currentSelected.type !== 'connector') {
          const bounds = getObjectBounds(currentSelected, objectsByIdRef.current);
          const handle = hitTestResizeHandle(world.x, world.y, bounds, camera.zoom);
          if (handle) {
            dragRef.current = {
              kind: 'resize',
              objectId: selectedIds[0],
              handle,
              startX: world.x,
              startY: world.y,
              origX: currentSelected.x,
              origY: currentSelected.y,
              origW: currentSelected.w,
              origH: currentSelected.h,
            };
            return;
          }
        }
      }

      const hit = hitTestObject(
        world.x,
        world.y,
        objectsRef.current,
        objectsByIdRef.current,
        camera.zoom,
      );

      if (hit) {
        let nextSelection: string[];
        if (e.shiftKey) {
          nextSelection = selectedIds.includes(hit.id)
            ? selectedIds.filter((id) => id !== hit.id)
            : [...selectedIds, hit.id];
        } else if (selectedIds.includes(hit.id)) {
          nextSelection = selectedIds;
        } else {
          nextSelection = [hit.id];
        }
        setSelectedIds(nextSelection);

        if (canEdit && nextSelection.includes(hit.id)) {
          const initialPositions = nextSelection
            .map((id) => objectsByIdRef.current.get(id))
            .filter((o): o is BoardObject => Boolean(o))
            .map((o) => ({ id: o.id, x: o.x, y: o.y }));

          dragRef.current = {
            kind: 'move',
            startWorldX: world.x,
            startWorldY: world.y,
            initialPositions,
          };
        } else {
          dragRef.current = { kind: 'none' };
        }
      } else {
        if (!e.shiftKey) {
          setSelectedIds([]);
        }
        dragRef.current = {
          kind: 'marquee',
          startWorldX: world.x,
          startWorldY: world.y,
          currWorldX: world.x,
          currWorldY: world.y,
        };
        marqueeRectRef.current = { x: world.x, y: world.y, w: 0, h: 0 };
        scheduleDraw();
      }
      return;
    }

    // Creation tools
    if (!canEdit) return;
    const objectType = tool as BoardObjectType;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');

    const startHit =
      objectType === 'connector'
        ? hitTestObject(
            world.x,
            world.y,
            objectsRef.current,
            objectsByIdRef.current,
            camera.zoom,
          )
        : null;

    doc.transact(() => {
      const yObj = new Y.Map<unknown>();
      yObj.set('id', id);
      yObj.set('type', objectType);
      yObj.set('x', world.x);
      yObj.set('y', world.y);
      yObj.set('w', objectType === 'connector' ? 0 : 1);
      yObj.set('h', objectType === 'connector' ? 0 : 1);
      yObj.set('text', objectType === 'sticky' ? 'New idea' : '');
      if (objectType === 'sticky') yObj.set('color', '#FEF08A');
      if (objectType === 'rect' || objectType === 'ellipse') yObj.set('fill', '#FFFFFF');
      if (objectType === 'frame') yObj.set('title', 'Frame');
      if (startHit) yObj.set('fromId', startHit.id);
      yObj.set('createdAt', now);
      yObj.set('updatedAt', now);
      objectsMap.set(id, yObj);
    }, LOCAL_ORIGIN);

    setSelectedIds([id]);
    dragRef.current = {
      kind: 'create',
      objectId: id,
      objectType,
      startX: world.x,
      startY: world.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = screenToWorld(sx, sy, cameraRef.current);

    awareness.setLocalStateField('cursor', { x: world.x, y: world.y });

    const drag = dragRef.current;
    if (drag.kind === 'none') return;

    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.startScreenX;
      const dy = e.clientY - drag.startScreenY;
      onCameraChange({
        ...cameraRef.current,
        panX: drag.startPanX + dx,
        panY: drag.startPanY + dy,
      });
      return;
    }

    if (drag.kind === 'marquee') {
      drag.currWorldX = world.x;
      drag.currWorldY = world.y;
      marqueeRectRef.current = {
        x: Math.min(drag.startWorldX, world.x),
        y: Math.min(drag.startWorldY, world.y),
        w: Math.abs(world.x - drag.startWorldX),
        h: Math.abs(world.y - drag.startWorldY),
      };
      scheduleDraw();
      return;
    }

    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');

    if (drag.kind === 'move') {
      const dx = world.x - drag.startWorldX;
      const dy = world.y - drag.startWorldY;
      const now = new Date().toISOString();
      doc.transact(() => {
        for (const item of drag.initialPositions) {
          const yObj = objectsMap.get(item.id);
          if (!yObj) continue;
          yObj.set('x', item.x + dx);
          yObj.set('y', item.y + dy);
          yObj.set('updatedAt', now);
        }
      }, LOCAL_ORIGIN);
      return;
    }

    if (drag.kind === 'resize') {
      const yObj = objectsMap.get(drag.objectId);
      if (!yObj) return;
      const dx = world.x - drag.startX;
      const dy = world.y - drag.startY;
      let { origX: nx, origY: ny, origW: nw, origH: nh } = drag;

      if (drag.handle.includes('e')) nw = Math.max(24, drag.origW + dx);
      if (drag.handle.includes('s')) nh = Math.max(24, drag.origH + dy);
      if (drag.handle.includes('w')) {
        const nextW = Math.max(24, drag.origW - dx);
        nx = drag.origX + (drag.origW - nextW);
        nw = nextW;
      }
      if (drag.handle.includes('n')) {
        const nextH = Math.max(24, drag.origH - dy);
        ny = drag.origY + (drag.origH - nextH);
        nh = nextH;
      }

      doc.transact(() => {
        yObj.set('x', nx);
        yObj.set('y', ny);
        yObj.set('w', nw);
        yObj.set('h', nh);
        yObj.set('updatedAt', new Date().toISOString());
      }, LOCAL_ORIGIN);
      return;
    }

    if (drag.kind === 'create') {
      const yObj = objectsMap.get(drag.objectId);
      if (!yObj) return;
      if (
        Math.hypot(world.x - drag.startX, world.y - drag.startY) >
        6 / cameraRef.current.zoom
      ) {
        drag.moved = true;
      }

      doc.transact(() => {
        if (drag.objectType === 'connector') {
          yObj.set('w', world.x - drag.startX);
          yObj.set('h', world.y - drag.startY);
        } else {
          yObj.set('x', Math.min(drag.startX, world.x));
          yObj.set('y', Math.min(drag.startY, world.y));
          yObj.set('w', Math.max(12, Math.abs(world.x - drag.startX)));
          yObj.set('h', Math.max(12, Math.abs(world.y - drag.startY)));
        }
      }, LOCAL_ORIGIN);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = { kind: 'none' };

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (drag.kind === 'marquee') {
      const box = marqueeRectRef.current;
      marqueeRectRef.current = null;
      if (box && (box.w > 4 || box.h > 4)) {
        const insideIds = objectsRef.current
          .filter((o) =>
            rectsIntersect(getObjectBounds(o, objectsByIdRef.current), box),
          )
          .map((o) => o.id);
        setSelectedIds(insideIds);
      }
      scheduleDraw();
      return;
    }

    if (drag.kind === 'create') {
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = screenToWorld(sx, sy, cameraRef.current);
      const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
      const yObj = objectsMap.get(drag.objectId);

      if (yObj && !drag.moved) {
        const defaults: Record<BoardObjectType, { w: number; h: number }> = {
          sticky: { w: 200, h: 160 },
          rect: { w: 180, h: 120 },
          ellipse: { w: 160, h: 120 },
          text: { w: 180, h: 48 },
          connector: { w: 160, h: 0 },
          frame: { w: 420, h: 300 },
        };
        const def = defaults[drag.objectType];
        doc.transact(() => {
          yObj.set('w', def.w);
          yObj.set('h', def.h);
        }, LOCAL_ORIGIN);
      } else if (yObj && drag.objectType === 'connector') {
        const endHit = hitTestObject(
          world.x,
          world.y,
          objectsRef.current.filter((o) => o.id !== drag.objectId),
          objectsByIdRef.current,
          cameraRef.current.zoom,
        );
        if (endHit && endHit.id !== yObj.get('fromId')) {
          doc.transact(() => {
            yObj.set('toId', endHit.id);
          }, LOCAL_ORIGIN);
        }
      }

      onToolChange('select');
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canEdit) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const world = screenToWorld(
      e.clientX - rect.left,
      e.clientY - rect.top,
      camera,
    );
    const hit = hitTestObject(
      world.x,
      world.y,
      objectsRef.current,
      objectsByIdRef.current,
      camera.zoom,
    );
    if (!hit || hit.type === 'connector') return;
    setSelectedIds([hit.id]);
    setEditingId(hit.id);
    setEditingText(hit.type === 'frame' ? (hit.title ?? 'Frame') : (hit.text ?? ''));
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const zoomFactor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.1, Math.min(4.0, camera.zoom * zoomFactor));
    const worldBefore = screenToWorld(sx, sy, camera);

    onCameraChange({
      zoom: nextZoom,
      panX: sx - worldBefore.x * nextZoom,
      panY: sy - worldBefore.y * nextZoom,
    });
  };

  const editingObj = editingId ? objectsByIdRef.current.get(editingId) : undefined;
  const editingScreenRect = editingObj
    ? (() => {
        const tl = worldToScreen(editingObj.x, editingObj.y, camera);
        return {
          left: tl.x,
          top: editingObj.type === 'frame' ? tl.y - 28 : tl.y,
          width: Math.max(120, editingObj.w * camera.zoom),
          height:
            editingObj.type === 'frame'
              ? 28
              : Math.max(40, editingObj.h * camera.zoom),
        };
      })()
    : null;

  const setSelectedColor = (color: string) => {
    if (selectedIds.length === 0 || !canEdit) return;
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    const now = new Date().toISOString();
    doc.transact(() => {
      for (const id of selectedIds) {
        const yObj = objectsMap.get(id);
        if (!yObj) continue;
        const type = yObj.get('type');
        if (type === 'sticky') yObj.set('color', color);
        else if (type === 'connector' || type === 'text') yObj.set('stroke', color);
        else yObj.set('fill', color);
        yObj.set('updatedAt', now);
      }
    }, LOCAL_ORIGIN);
  };

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
        className={`w-full h-full block touch-none ${
          spacePressed || tool === 'hand'
            ? 'cursor-grab active:cursor-grabbing'
            : tool === 'select'
              ? 'cursor-default'
              : 'cursor-crosshair'
        }`}
      />

      {/* Contextual color picker for selected object(s) */}
      {selectedIds.length > 0 && canEdit && !editingId && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur border border-slate-200 rounded-full shadow-lg px-3 py-1.5 flex items-center gap-1.5 z-20">
          {selectedIds.length > 1 && (
            <span className="text-[11px] font-bold text-indigo-600 pr-1">
              {selectedIds.length} selected
            </span>
          )}
          {COLOR_PALETTE.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              title={swatch.name}
              onClick={() => setSelectedColor(swatch.value)}
              style={{ backgroundColor: swatch.value }}
              className="w-5 h-5 rounded-full border border-slate-300 hover:scale-110 transition cursor-pointer"
            />
          ))}
          <div className="w-px h-4 bg-slate-200 mx-1" />
          <button
            type="button"
            onClick={() => {
              const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
              doc.transact(() => {
                for (const id of selectedIds) objectsMap.delete(id);
              }, LOCAL_ORIGIN);
              setSelectedIds([]);
            }}
            className="text-xs font-medium text-rose-600 hover:text-rose-700 px-2 py-0.5 rounded cursor-pointer"
          >
            Delete
          </button>
        </div>
      )}

      {/* Inline text editor overlay */}
      {editingObj && editingScreenRect && (
        <textarea
          autoFocus
          value={editingText}
          onChange={(e) => setEditingText(e.target.value)}
          onBlur={commitInlineText}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              commitInlineText();
            } else if (e.key === 'Escape') {
              setEditingId(null);
            }
          }}
          style={{
            left: editingScreenRect.left,
            top: editingScreenRect.top,
            width: editingScreenRect.width,
            height: editingScreenRect.height,
          }}
          className="absolute z-30 p-2 rounded-md border-2 border-indigo-500 bg-white/95 text-slate-900 text-sm font-medium resize-none focus:outline-none shadow-lg"
        />
      )}
    </div>
  );
};
