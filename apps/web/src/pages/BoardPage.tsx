import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Circle,
  Download,
  Frame,
  Hand,
  History,
  LayoutTemplate,
  MessageSquare,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  RotateCcw,
  Share2,
  Sparkles,
  Square,
  StickyNote,
  Type,
  Undo2,
  Wifi,
  WifiOff,
  Copy,
  Check,
  X,
} from 'lucide-react';
import type {
  AiJobResult,
  AiJobType,
  AiObjectOperation,
  BoardComment,
  BoardMemberSummary,
  BoardObject,
  BoardRole,
  ShareableRole,
} from '@mirro/shared';
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import { WebsocketProvider } from 'y-websocket';
import { WhiteboardCanvas } from '../canvas/WhiteboardCanvas';
import {
  exportBoardAsPdf,
  exportBoardAsPng,
  exportBoardAsSvg,
} from '../canvas/exportBoard';
import { screenToWorld } from '../canvas/geometry';
import { insertBoardTemplate, TemplateId, WorldBox } from '../canvas/templates';
import {
  AwarenessState,
  Camera,
  pickUserColor,
  ToolType,
} from '../canvas/types';
import { AIFacilitatorPanel } from '../components/AIFacilitatorPanel';
import { CommentsPanel } from '../components/CommentsPanel';
import { NotificationBell } from '../components/NotificationBell';
import { VersionHistoryDrawer } from '../components/VersionHistoryDrawer';
import { VoiceToStickyButton } from '../components/VoiceToStickyButton';
import {
  api,
  BoardSummary,
  getStoredToken,
  getWsBaseUrl,
  User,
} from '../lib/api';

interface BoardPageProps {
  boardId: string;
  tokenOverride?: string | null;
  shareToken?: string | null;
  currentUser: User | null;
  onBackToDashboard: () => void;
}

type ConnectionState = 'live' | 'syncing' | 'offline';

export const BoardPage: React.FC<BoardPageProps> = ({
  boardId,
  tokenOverride,
  shareToken,
  currentUser,
  onBackToDashboard,
}) => {
  const token = tokenOverride ?? getStoredToken();
  const [board, setBoard] = useState<BoardSummary | null>(null);
  const [role, setRole] = useState<BoardRole>('viewer');
  const [user, setUser] = useState<User | null>(currentUser);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tool, setTool] = useState<ToolType>('select');
  const [camera, setCamera] = useState<Camera>({ panX: 0, panY: 0, zoom: 1 });
  const [connectionState, setConnectionState] =
    useState<ConnectionState>('syncing');
  const [collaborators, setCollaborators] = useState<
    Array<{ clientId: number; name: string; color: string }>
  >([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Share modal
  const [showShare, setShowShare] = useState(false);
  const [shareRole, setShareRole] = useState<ShareableRole>('editor');
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Sprint 3 & 4 sidebars, menus & data
  const [rightPanel, setRightPanel] = useState<'none' | 'comments' | 'history' | 'ai'>('none');
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showTemplatesMenu, setShowTemplatesMenu] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [members, setMembers] = useState<BoardMemberSummary[]>([]);
  const [notifRefreshSignal, setNotifRefreshSignal] = useState(0);
  const [aiToast, setAiToast] = useState<{
    jobId: string;
    type: AiJobType;
    bounds: WorldBox | null;
  } | null>(null);

  const canvasStageRef = useRef<HTMLDivElement | null>(null);
  const undoManagerRef = useRef<Y.UndoManager | null>(null);
  const lastUndoableAiJobIdRef = useRef<string | null>(null);
  const lastActionSourceRef = useRef<'local' | 'ai'>('local');

  const doc = useMemo(() => new Y.Doc(), [boardId]);

  const [wsProvider, setWsProvider] = useState<WebsocketProvider | null>(null);

  // Load board metadata & verify RBAC role (plus optional share auto-join)
  useEffect(() => {
    let cancelled = false;
    async function loadMeta() {
      if (!token) {
        setError('Authentication token required to open board.');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        if (shareToken) {
          await api.joinShareLink(shareToken);
        }
        const [meRes, boardRes] = await Promise.all([
          user ? Promise.resolve({ user }) : api.me(token),
          api.getBoard(boardId, token),
        ]);
        if (cancelled) return;
        setUser(meRes.user);
        setBoard(boardRes.board);
        setRole(boardRes.role);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load board');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void loadMeta();
    return () => {
      cancelled = true;
    };
  }, [boardId, shareToken, token]);

  // Setup Yjs IndexedDB + WebsocketProvider + UndoManager once authorized
  useEffect(() => {
    if (!token || !board || !user) return;

    const idb = new IndexeddbPersistence(`mirro-board-${boardId}`, doc);
    const provider = new WebsocketProvider(getWsBaseUrl(), boardId, doc, {
      params: { token },
    });

    provider.awareness.setLocalStateField('user', {
      id: user.id,
      name: user.name,
      color: pickUserColor(user.id),
    });

    const updateCollaborators = () => {
      const list: Array<{ clientId: number; name: string; color: string }> = [];
      provider.awareness.getStates().forEach((raw, clientId) => {
        const state = raw as AwarenessState;
        if (state.user) {
          list.push({
            clientId,
            name: state.user.name,
            color: state.user.color,
          });
        }
      });
      setCollaborators(list);
    };

    updateCollaborators();
    provider.awareness.on('change', updateCollaborators);

    let wsConnected = false;
    let wsSynced = false;

    const recomputeStatus = () => {
      if (!navigator.onLine || !wsConnected) {
        setConnectionState('offline');
      } else if (wsSynced) {
        setConnectionState('live');
      } else {
        setConnectionState('syncing');
      }
    };

    provider.on('status', (evt: { status: string }) => {
      wsConnected = evt.status === 'connected';
      if (!wsConnected) wsSynced = false;
      recomputeStatus();
    });

    provider.on('sync', (synced: boolean) => {
      wsSynced = synced;
      recomputeStatus();
    });

    const onOnline = () => recomputeStatus();
    const onOffline = () => setConnectionState('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const objectsMap = doc.getMap('objects');
    const um = new Y.UndoManager(objectsMap, {
      trackedOrigins: new Set([null, 'local-user', 'ai-facilitator']),
    });
    undoManagerRef.current = um;

    const syncUndoFlags = () => {
      setCanUndo(um.canUndo());
      setCanRedo(um.canRedo());
      lastActionSourceRef.current = 'local';
    };
    um.on('stack-item-added', syncUndoFlags);
    um.on('stack-item-popped', syncUndoFlags);
    um.on('stack-cleared', syncUndoFlags);

    setWsProvider(provider);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      provider.awareness.off('change', updateCollaborators);
      um.destroy();
      undoManagerRef.current = null;
      provider.destroy();
      void idb.destroy();
      setWsProvider(null);
    };
  }, [board, boardId, doc, token, user]);

  // Ctrl+Z / Ctrl+Y keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const um = undoManagerRef.current;
      if (!um) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (
          lastActionSourceRef.current === 'ai' &&
          lastUndoableAiJobIdRef.current &&
          token
        ) {
          const jobId = lastUndoableAiJobIdRef.current;
          lastUndoableAiJobIdRef.current = null;
          lastActionSourceRef.current = 'local';
          setAiToast(null);
          void api.undoAiJob(boardId, jobId, token);
        } else {
          um.undo();
        }
      } else if (
        e.key.toLowerCase() === 'y' ||
        (e.key.toLowerCase() === 'z' && e.shiftKey)
      ) {
        e.preventDefault();
        um.redo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const canEdit = role === 'owner' || role === 'editor';

  useEffect(() => {
    if (!canEdit && rightPanel === 'ai') {
      setRightPanel('none');
    }
  }, [canEdit, rightPanel]);

  const focusWorldBounds = useCallback((box: WorldBox) => {
    const rect = canvasStageRef.current?.getBoundingClientRect();
    const viewW = rect?.width || Math.max(400, window.innerWidth - 384);
    const viewH = rect?.height || Math.max(300, window.innerHeight - 56);
    const boxW = Math.max(120, box.maxX - box.minX);
    const boxH = Math.max(120, box.maxY - box.minY);
    const fitZoom = Math.min(
      1,
      Math.max(0.3, Math.min((viewW - 120) / boxW, (viewH - 120) / boxH)),
    );
    const centerX = (box.minX + box.maxX) / 2;
    const centerY = (box.minY + box.maxY) / 2;
    setCamera({
      zoom: fitZoom,
      panX: viewW / 2 - centerX * fitZoom,
      panY: viewH / 2 - centerY * fitZoom,
    });
  }, []);

  const computeOperationsBounds = useCallback(
    (operations?: AiObjectOperation[]): WorldBox | null => {
      if (!operations || operations.length === 0) return null;
      const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;

      for (const op of operations) {
        if (op.op === 'create') {
          if (op.object.type === 'connector') continue;
          const x = Number(op.object.x ?? 0);
          const y = Number(op.object.y ?? 0);
          const w = Number(op.object.w ?? 180);
          const h = Number(op.object.h ?? 120);
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + w);
          maxY = Math.max(maxY, y + h);
        } else if (op.op === 'update') {
          const existing = objectsMap.get(op.id);
          const x = Number(op.fields.x ?? existing?.get('x') ?? 0);
          const y = Number(op.fields.y ?? existing?.get('y') ?? 0);
          const w = Number(op.fields.w ?? existing?.get('w') ?? 180);
          const h = Number(op.fields.h ?? existing?.get('h') ?? 120);
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x + w);
          maxY = Math.max(maxY, y + h);
        }
      }

      if (!Number.isFinite(minX)) return null;
      return { minX, minY, maxX, maxY };
    },
    [doc],
  );

  const refreshCommentsAndMembers = useCallback(async () => {
    if (!token || !board) return;
    try {
      const [cRes, mRes] = await Promise.all([
        api.listComments(boardId, token),
        api.listBoardMembers(boardId, token),
      ]);
      setComments(cRes.comments);
      setMembers(mRes.members);
    } catch {
      // Ignore transient errors
    }
  }, [board, boardId, token]);

  useEffect(() => {
    void refreshCommentsAndMembers();
  }, [refreshCommentsAndMembers]);

  const unresolvedCommentCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of comments) {
      if (!c.resolved && c.object_id) {
        counts.set(c.object_id, (counts.get(c.object_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [comments]);

  const readCurrentObjects = useCallback((): BoardObject[] => {
    const list: BoardObject[] = [];
    doc.getMap<Y.Map<unknown>>('objects').forEach((m) => {
      list.push(m.toJSON() as BoardObject);
    });
    return list;
  }, [doc]);

  const handleInsertTemplate = (templateId: TemplateId) => {
    if (!canEdit) return;
    const rect = canvasStageRef.current?.getBoundingClientRect();
    const center = screenToWorld(
      (rect?.width ?? window.innerWidth) / 2,
      (rect?.height ?? window.innerHeight) / 2,
      camera,
    );
    const box = insertBoardTemplate(doc, templateId, center);
    focusWorldBounds(box);
    setShowTemplatesMenu(false);
  };

  const handleVoiceSticky = (text: string) => {
    if (!canEdit) return;
    const center = screenToWorld(
      window.innerWidth / 2,
      window.innerHeight / 2,
      camera,
    );
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const objectsMap = doc.getMap<Y.Map<unknown>>('objects');
    doc.transact(() => {
      const yObj = new Y.Map<unknown>();
      yObj.set('id', id);
      yObj.set('type', 'sticky');
      yObj.set('x', Math.round(center.x - 100));
      yObj.set('y', Math.round(center.y - 80));
      yObj.set('w', 200);
      yObj.set('h', 160);
      yObj.set('text', text);
      yObj.set('color', '#FEF08A');
      yObj.set('createdAt', now);
      yObj.set('updatedAt', now);
      objectsMap.set(id, yObj);
    }, 'local-user');
  };

  const handleAiUndoToast = async () => {
    if (!aiToast || !token) return;
    const jobId = aiToast.jobId;
    setAiToast(null);
    lastUndoableAiJobIdRef.current = null;
    await api.undoAiJob(boardId, jobId, token);
  };

  const handleGenerateShare = async () => {
    try {
      const res = await api.createShareLink(boardId, shareRole);
      setShareUrl(
        `${window.location.origin}/board/${boardId}?share=${res.share_link.token}`,
      );
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    }
  };

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-slate-50 text-slate-500 text-sm">
        Connecting to board...
      </div>
    );
  }

  if (error || !board || !wsProvider) {
    return (
      <div className="h-screen flex flex-col items-center justify-center bg-slate-50 p-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-md w-full text-center space-y-3 shadow-sm">
          <h2 className="font-bold text-slate-900">Unable to open board</h2>
          <p className="text-sm text-rose-600">{error ?? 'Initializing...'}</p>
          <button
            type="button"
            onClick={onBackToDashboard}
            className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold cursor-pointer"
          >
            Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  const tools: Array<{
    id: ToolType;
    label: string;
    shortcut: string;
    icon: React.ReactNode;
    requiresEdit?: boolean;
  }> = [
    { id: 'select', label: 'Select', shortcut: 'V', icon: <MousePointer2 className="w-4 h-4" /> },
    { id: 'hand', label: 'Pan', shortcut: 'H', icon: <Hand className="w-4 h-4" /> },
    { id: 'sticky', label: 'Sticky Note', shortcut: 'S', icon: <StickyNote className="w-4 h-4" />, requiresEdit: true },
    { id: 'rect', label: 'Rectangle', shortcut: 'R', icon: <Square className="w-4 h-4" />, requiresEdit: true },
    { id: 'ellipse', label: 'Ellipse', shortcut: 'E', icon: <Circle className="w-4 h-4" />, requiresEdit: true },
    { id: 'text', label: 'Text', shortcut: 'T', icon: <Type className="w-4 h-4" />, requiresEdit: true },
    { id: 'connector', label: 'Connector', shortcut: 'C', icon: <ArrowUpRight className="w-4 h-4" />, requiresEdit: true },
    { id: 'frame', label: 'Frame', shortcut: 'F', icon: <Frame className="w-4 h-4" />, requiresEdit: true },
  ];

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-50 overflow-hidden">
      {/* Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-3 sm:px-4 flex items-center justify-between gap-2 shrink-0 z-20 overflow-x-auto">
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={onBackToDashboard}
            className="p-2 rounded-lg text-slate-600 hover:bg-slate-100 shrink-0 cursor-pointer"
            title="Back to Dashboard"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="font-bold text-sm text-slate-900 truncate">
                {board.title}
              </h1>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-600 whitespace-nowrap shrink-0">
                {role}
              </span>
            </div>
          </div>

          {canEdit && (
            <div className="flex items-center gap-1 ml-1 sm:ml-3 pl-2 sm:pl-3 border-l border-slate-200 shrink-0">
              <button
                type="button"
                disabled={!canUndo}
                onClick={() => undoManagerRef.current?.undo()}
                title="Undo (Ctrl+Z)"
                className="p-1.5 rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
              >
                <Undo2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={!canRedo}
                onClick={() => undoManagerRef.current?.redo()}
                title="Redo (Ctrl+Y)"
                className="p-1.5 rounded-md text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
              >
                <Redo2 className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {/* Active Collaborators */}
          <div className="hidden md:flex items-center -space-x-1.5 shrink-0">
            {collaborators.slice(0, 6).map((c) => (
              <div
                key={c.clientId}
                title={c.name}
                style={{ backgroundColor: c.color }}
                className="w-7 h-7 rounded-full border-2 border-white flex items-center justify-center text-[11px] font-bold text-white shadow-xs"
              >
                {c.name.slice(0, 2).toUpperCase()}
              </div>
            ))}
          </div>

          {/* Connection status pill */}
          <div
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap shrink-0 ${
              connectionState === 'live'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : connectionState === 'syncing'
                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                  : 'bg-slate-100 text-slate-700 border-slate-300'
            }`}
          >
            {connectionState === 'offline' ? (
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Wifi className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>
              {connectionState === 'live'
                ? 'Live'
                : connectionState === 'syncing'
                  ? 'Syncing...'
                  : 'Offline (saved locally)'}
            </span>
          </div>

          {role === 'owner' && (
            <button
              type="button"
              onClick={() => {
                setShowShare(true);
                setShareUrl(null);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              Share
            </button>
          )}

          {canEdit && (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  setShowTemplatesMenu((v) => !v);
                  setShowExportMenu(false);
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                <LayoutTemplate className="w-3.5 h-3.5" />
                Templates
              </button>
              {showTemplatesMenu && (
                <div className="absolute right-0 mt-2 w-48 bg-white border border-slate-200 rounded-xl shadow-xl py-1 z-40">
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate('sprint-retro')}
                    className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-indigo-50 cursor-pointer"
                  >
                    Sprint Retro (3 columns)
                  </button>
                  <button
                    type="button"
                    onClick={() => handleInsertTemplate('user-journey')}
                    className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-indigo-50 cursor-pointer"
                  >
                    User Journey (4 stages)
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowExportMenu((v) => !v);
                setShowTemplatesMenu(false);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export
            </button>
            {showExportMenu && (
              <div className="absolute right-0 mt-2 w-40 bg-white border border-slate-200 rounded-xl shadow-xl py-1 z-40">
                <button
                  type="button"
                  onClick={() => {
                    exportBoardAsPng(readCurrentObjects(), board.title);
                    setShowExportMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-indigo-50 cursor-pointer"
                >
                  Export PNG
                </button>
                <button
                  type="button"
                  onClick={() => {
                    exportBoardAsSvg(readCurrentObjects(), board.title);
                    setShowExportMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-indigo-50 cursor-pointer"
                >
                  Export SVG
                </button>
                <button
                  type="button"
                  onClick={() => {
                    exportBoardAsPdf(readCurrentObjects(), board.title);
                    setShowExportMenu(false);
                  }}
                  className="w-full text-left px-3 py-2 text-xs font-medium text-slate-700 hover:bg-indigo-50 cursor-pointer"
                >
                  Export PDF
                </button>
              </div>
            )}
          </div>

          <VoiceToStickyButton
            disabled={!canEdit}
            onCreateSticky={handleVoiceSticky}
          />

          <button
            type="button"
            disabled={!canEdit}
            title={
              canEdit
                ? 'Open AI Facilitator'
                : 'AI Facilitator requires Owner or Editor role'
            }
            onClick={() => {
              if (!canEdit) return;
              setRightPanel((p) => (p === 'ai' ? 'none' : 'ai'));
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              rightPanel === 'ai'
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            AI Facilitator
          </button>

          <button
            type="button"
            onClick={() =>
              setRightPanel((p) => (p === 'comments' ? 'none' : 'comments'))
            }
            title="Comments & @Mentions"
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
              rightPanel === 'comments'
                ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                : 'border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>{comments.filter((c) => !c.resolved).length}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              setRightPanel((p) => (p === 'history' ? 'none' : 'history'))
            }
            title="Version History"
            className={`p-2 rounded-lg border cursor-pointer ${
              rightPanel === 'history'
                ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                : 'border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <History className="w-4 h-4" />
          </button>

          {token && (
            <NotificationBell
              token={token}
              refreshSignal={notifRefreshSignal}
            />
          )}
        </div>
      </header>

      {/* Canvas workspace + optional right drawer */}
      <div className="relative flex-1 flex min-h-0 overflow-hidden">
        <div ref={canvasStageRef} className="relative flex-1 min-w-0 overflow-hidden">
          <WhiteboardCanvas
            doc={doc}
            awareness={wsProvider.awareness}
            canEdit={canEdit}
            tool={tool}
            onToolChange={setTool}
            camera={camera}
            onCameraChange={setCamera}
            unresolvedCommentCounts={unresolvedCommentCounts}
            onSelectionChange={setSelectedIds}
          />

          {aiToast && canEdit && (
            <div className="absolute bottom-5 left-1/2 -translate-x-1/2 bg-slate-900 text-white px-4 py-2 rounded-full shadow-xl flex items-center gap-3 text-xs whitespace-nowrap z-30">
              <span>AI edit applied ({aiToast.type})</span>
              {aiToast.bounds && (
                <button
                  type="button"
                  onClick={() => focusWorldBounds(aiToast.bounds!)}
                  className="font-bold text-sky-300 hover:text-sky-200 underline cursor-pointer"
                >
                  Jump to result
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleAiUndoToast()}
                className="font-bold text-amber-300 hover:text-amber-200 underline cursor-pointer"
              >
                Undo
              </button>
              <button
                type="button"
                onClick={() => setAiToast(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

        {/* Left Tool Dock */}
        <aside className="absolute left-4 top-1/2 -translate-y-1/2 bg-white/95 backdrop-blur border border-slate-200 rounded-2xl shadow-lg p-1.5 flex flex-col gap-1 z-20">
          {tools.map((t) => {
            const disabled = Boolean(t.requiresEdit && !canEdit);
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                disabled={disabled}
                onClick={() => setTool(t.id)}
                title={`${t.label} (${t.shortcut})`}
                className={`p-2.5 rounded-xl transition flex items-center justify-center cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {t.icon}
              </button>
            );
          })}
        </aside>

        {/* Bottom-right Zoom Controls */}
        <div className="absolute bottom-4 right-4 bg-white/95 backdrop-blur border border-slate-200 rounded-xl shadow-md px-2 py-1.5 flex items-center gap-1 z-20">
          <button
            type="button"
            onClick={() =>
              setCamera((c) => ({ ...c, zoom: Math.max(0.1, c.zoom * 0.85) }))
            }
            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
            title="Zoom out"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="text-xs font-semibold text-slate-700 w-12 text-center">
            {Math.round(camera.zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() =>
              setCamera((c) => ({ ...c, zoom: Math.min(4, c.zoom * 1.15) }))
            }
            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
            title="Zoom in"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setCamera({ panX: 0, panY: 0, zoom: 1 })}
            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
            title="Reset zoom & pan"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
        </div>

        {rightPanel === 'comments' && token && (
          <CommentsPanel
            boardId={boardId}
            token={token}
            role={role}
            comments={comments}
            members={members}
            selectedObjectId={selectedIds[0] ?? null}
            onCommentsChanged={() => void refreshCommentsAndMembers()}
            onCommentCreated={() => setNotifRefreshSignal((n) => n + 1)}
            onClose={() => setRightPanel('none')}
          />
        )}

        {rightPanel === 'history' && token && (
          <VersionHistoryDrawer
            boardId={boardId}
            token={token}
            canEdit={canEdit}
            onClose={() => setRightPanel('none')}
          />
        )}

        {rightPanel === 'ai' && canEdit && token && (
          <AIFacilitatorPanel
            boardId={boardId}
            token={token}
            canEdit={canEdit}
            selectedIds={selectedIds}
            viewportCenter={screenToWorld(
              window.innerWidth / 2,
              window.innerHeight / 2,
              camera,
            )}
            onCommentsAdded={() => void refreshCommentsAndMembers()}
            onJobCompleted={(jobId, type, result?: AiJobResult) => {
              const bounds = computeOperationsBounds(result?.operations);
              if (type === 'diagram' && bounds) {
                focusWorldBounds(bounds);
              }
              if (result?.undoOps && !result.undone) {
                lastUndoableAiJobIdRef.current = jobId;
                lastActionSourceRef.current = 'ai';
                setAiToast({ jobId, type, bounds });
              }
            }}
            onJumpToOperations={(ops) => {
              const bounds = computeOperationsBounds(ops);
              if (bounds) focusWorldBounds(bounds);
            }}
            onClose={() => setRightPanel('none')}
          />
        )}
      </div>

      {/* Share Modal */}
      {showShare && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Share Board</h3>
              <button
                onClick={() => setShowShare(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <select
              value={shareRole}
              onChange={(e) => setShareRole(e.target.value as ShareableRole)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
            >
              <option value="editor">Editor</option>
              <option value="commenter">Commenter</option>
              <option value="viewer">Viewer</option>
            </select>
            <button
              type="button"
              onClick={handleGenerateShare}
              className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
            >
              Generate Share Link
            </button>
            {shareUrl && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                <div className="text-xs font-mono break-all text-slate-700">
                  {shareUrl}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(shareUrl);
                    setCopied(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copied ? 'Copied!' : 'Copy Link'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
