import React, { useEffect, useState } from 'react';
import { History, Plus, RotateCcw, X } from 'lucide-react';
import type { BoardVersionSummary } from '@mirro/shared';
import { api } from '../lib/api';

interface VersionHistoryDrawerProps {
  boardId: string;
  token: string;
  canEdit: boolean;
  onClose: () => void;
}

export const VersionHistoryDrawer: React.FC<VersionHistoryDrawerProps> = ({
  boardId,
  token,
  canEdit,
  onClose,
}) => {
  const [versions, setVersions] = useState<BoardVersionSummary[]>([]);
  const [label, setLabel] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadVersions = async () => {
    setLoading(true);
    try {
      const res = await api.listVersions(boardId, token);
      setVersions(res.versions);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to load versions');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadVersions();
  }, [boardId]);

  const handleSaveCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatusMsg(null);
    try {
      await api.createVersion(boardId, label.trim() || undefined, token);
      setLabel('');
      await loadVersions();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to save checkpoint');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (version: BoardVersionSummary) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await api.restoreVersion(boardId, version.id, token);
      setStatusMsg(
        `Restored v${res.restored_version} (${res.objects_count} objects)`,
      );
      await loadVersions();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="w-80 bg-white border-l border-slate-200 flex flex-col h-full min-h-0 shrink-0 z-20 shadow-lg">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-indigo-600" />
          <h2 className="font-bold text-sm text-slate-900">Version History</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md text-slate-400 hover:text-slate-600 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {canEdit && (
        <form
          onSubmit={handleSaveCheckpoint}
          className="p-3 border-b border-slate-100 space-y-2"
        >
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Checkpoint label (optional)..."
            className="w-full px-3 py-1.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={busy}
            className="w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Save Checkpoint
          </button>
        </form>
      )}

      {statusMsg && (
        <div className="mx-3 mt-3 px-3 py-2 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-medium">
          {statusMsg}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {loading ? (
          <div className="text-xs text-slate-400 text-center py-6">
            Loading checkpoints...
          </div>
        ) : versions.length === 0 ? (
          <div className="text-xs text-slate-500 text-center py-6">
            No snapshots yet. Auto-compaction runs every 50 updates, or create a manual checkpoint above.
          </div>
        ) : (
          versions.map((v) => (
            <div
              key={v.id}
              className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-700">
                  v{v.version}
                </span>
                <span className="text-[11px] text-slate-400">
                  {new Date(v.created_at).toLocaleString()}
                </span>
              </div>
              <div className="text-xs font-medium text-slate-800">
                {v.label || 'Snapshot'}
              </div>
              {canEdit && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleRestore(v)}
                  className="w-full py-1.5 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-indigo-50 hover:border-indigo-200 text-xs font-semibold text-slate-700 hover:text-indigo-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore This Version
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
