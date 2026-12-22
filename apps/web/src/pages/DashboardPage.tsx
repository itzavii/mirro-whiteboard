import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  FolderPlus,
  Layers,
  Link2,
  LogOut,
  Plus,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import type { ShareableRole } from '@mirro/shared';
import { api, BoardSummary, User, Workspace } from '../lib/api';

interface DashboardPageProps {
  user: User;
  onOpenBoard: (boardId: string) => void;
  onLogout: () => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  user,
  onOpenBoard,
  onLogout,
}) => {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [selectedWsId, setSelectedWsId] = useState<string>('');
  const [newWsName, setNewWsName] = useState('');
  const [newBoardTitle, setNewBoardTitle] = useState('');
  const [joinToken, setJoinToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Share modal state
  const [shareBoard, setShareBoard] = useState<BoardSummary | null>(null);
  const [shareRole, setShareRole] = useState<ShareableRole>('editor');
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const [wsRes, boardsRes] = await Promise.all([
        api.listWorkspaces(),
        api.listBoards(),
      ]);
      setWorkspaces(wsRes.workspaces);
      setBoards(boardsRes.boards);
      if (wsRes.workspaces.length > 0 && !selectedWsId) {
        setSelectedWsId(wsRes.workspaces[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    setError(null);
    try {
      const res = await api.createWorkspace(newWsName.trim());
      setWorkspaces((prev) => [res.workspace, ...prev]);
      setSelectedWsId(res.workspace.id);
      setNewWsName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace');
    }
  };

  const handleCreateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBoardTitle.trim()) return;
    setError(null);
    try {
      let wsId = selectedWsId;
      if (!wsId) {
        const ws = await api.createWorkspace('Personal Workspace');
        setWorkspaces([ws.workspace]);
        wsId = ws.workspace.id;
        setSelectedWsId(wsId);
      }
      const res = await api.createBoard(wsId, newBoardTitle.trim());
      setNewBoardTitle('');
      onOpenBoard(res.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create board');
    }
  };

  const handleDeleteBoard = async (boardId: string) => {
    try {
      await api.deleteBoard(boardId);
      setBoards((prev) => prev.filter((b) => b.id !== boardId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete board');
    }
  };

  const handleCreateShare = async () => {
    if (!shareBoard) return;
    try {
      const res = await api.createShareLink(shareBoard.id, shareRole);
      const url = `${window.location.origin}/board/${shareBoard.id}?share=${res.share_link.token}`;
      setGeneratedUrl(url);
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create share link');
    }
  };

  const handleJoinToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinToken.trim();
    if (!raw) return;
    setError(null);
    try {
      let token = raw;
      if (raw.includes('share=')) {
        const parsed = new URL(raw);
        token = parsed.searchParams.get('share') ?? raw;
      }
      const res = await api.joinShareLink(token);
      setJoinToken('');
      onOpenBoard(res.board_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid or expired share link');
    }
  };

  const filteredBoards = selectedWsId
    ? boards.filter((b) => b.workspace_id === selectedWsId || b.role !== 'owner')
    : boards;

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 flex items-center justify-center text-white">
            <Layers className="w-4 h-4" />
          </div>
          <span className="font-bold text-lg text-slate-900">Mirro</span>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-sm font-semibold text-slate-800">{user.name}</div>
            <div className="text-xs text-slate-500">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      <main className="max-w-6xl w-full mx-auto p-6 space-y-6">
        {error && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm flex items-center justify-between">
            <span>{error}</span>
            <button onClick={() => setError(null)} className="text-rose-500 hover:text-rose-700">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid md:grid-cols-3 gap-6">
          {/* Workspaces sidebar */}
          <section className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">
              Workspaces
            </h2>

            <form onSubmit={handleCreateWorkspace} className="flex gap-2">
              <input
                type="text"
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                placeholder="New workspace name..."
                className="flex-1 px-3 py-2 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="submit"
                className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium inline-flex items-center gap-1 cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" />
              </button>
            </form>

            <div className="space-y-1">
              <button
                type="button"
                onClick={() => setSelectedWsId('')}
                className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                  selectedWsId === ''
                    ? 'bg-indigo-50 text-indigo-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                All Accessible Boards
              </button>
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  onClick={() => setSelectedWsId(ws.id)}
                  className={`w-full text-left px-3 py-2 rounded-lg text-sm font-medium transition cursor-pointer ${
                    selectedWsId === ws.id
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {ws.name}
                </button>
              ))}
            </div>

            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Join via Share Link
              </h3>
              <form onSubmit={handleJoinToken} className="flex gap-2">
                <input
                  type="text"
                  value={joinToken}
                  onChange={(e) => setJoinToken(e.target.value)}
                  placeholder="Paste share URL or token..."
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer"
                >
                  Join
                </button>
              </form>
            </div>
          </section>

          {/* Boards grid */}
          <section className="md:col-span-2 space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5">
              <form onSubmit={handleCreateBoard} className="flex gap-3">
                <input
                  type="text"
                  value={newBoardTitle}
                  onChange={(e) => setNewBoardTitle(e.target.value)}
                  placeholder="Create a new whiteboard (e.g., System Architecture)..."
                  className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  className="px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  New Board
                </button>
              </form>
            </div>

            {loading ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-400 text-sm">
                Loading boards...
              </div>
            ) : filteredBoards.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-10 text-center text-slate-500 text-sm">
                No boards yet. Create your first whiteboard above!
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 gap-4">
                {filteredBoards.map((board) => (
                  <div
                    key={board.id}
                    className="bg-white rounded-xl border border-slate-200 p-5 hover:border-indigo-300 hover:shadow-md transition flex flex-col justify-between"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-semibold text-slate-900 truncate">
                          {board.title}
                        </h3>
                        <span className="px-2 py-0.5 text-[11px] font-semibold uppercase rounded-full bg-slate-100 text-slate-600">
                          {board.role}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">
                        Updated {new Date(board.updated_at).toLocaleString()}
                      </p>
                    </div>

                    <div className="mt-5 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenBoard(board.id)}
                        className="flex-1 py-2 px-3 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold cursor-pointer"
                      >
                        Open Canvas
                      </button>

                      {board.role === 'owner' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setShareBoard(board);
                              setGeneratedUrl(null);
                              setCopied(false);
                            }}
                            title="Share board"
                            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            <Share2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBoard(board.id)}
                            title="Delete board"
                            className="p-2 rounded-lg border border-slate-200 text-rose-500 hover:bg-rose-50 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </main>

      {/* Share modal */}
      {shareBoard && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 flex items-center gap-2">
                <Link2 className="w-4 h-4 text-indigo-600" />
                Share &ldquo;{shareBoard.title}&rdquo;
              </h3>
              <button
                onClick={() => setShareBoard(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Access Role
              </label>
              <select
                value={shareRole}
                onChange={(e) => setShareRole(e.target.value as ShareableRole)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm"
              >
                <option value="editor">Editor (draw, edit, delete)</option>
                <option value="commenter">Commenter (view + comment)</option>
                <option value="viewer">Viewer (read-only)</option>
              </select>
            </div>

            <button
              type="button"
              onClick={handleCreateShare}
              className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold cursor-pointer"
            >
              Generate Share Link
            </button>

            {generatedUrl && (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                <div className="text-xs font-mono break-all text-slate-700">
                  {generatedUrl}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(generatedUrl);
                    setCopied(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied!' : 'Copy Share Link'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
