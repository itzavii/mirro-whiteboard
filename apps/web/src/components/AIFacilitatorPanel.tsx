import React, { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  GitBranch,
  Layers,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AiJobRecord,
  AiJobType,
  AiProgressEvent,
} from '@mirro/shared';
import { api } from '../lib/api';

interface AIFacilitatorPanelProps {
  boardId: string;
  token: string;
  canEdit: boolean;
  selectedIds: string[];
  viewportCenter: { x: number; y: number };
  onCommentsAdded: () => void;
  onUndoableJobCompleted: (jobId: string, type: AiJobType) => void;
  onClose: () => void;
}

export const AIFacilitatorPanel: React.FC<AIFacilitatorPanelProps> = ({
  boardId,
  token,
  canEdit,
  selectedIds,
  viewportCenter,
  onCommentsAdded,
  onUndoableJobCompleted,
  onClose,
}) => {
  const [jobs, setJobs] = useState<AiJobRecord[]>([]);
  const [diagramPrompt, setDiagramPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [undoNotice, setUndoNotice] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const res = await api.listAiJobs(boardId, token);
      setJobs(res.jobs);
    } catch {
      // Ignore transient errors
    }
  }, [boardId, token]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // Live SSE progress subscription
  useEffect(() => {
    const es = new EventSource(api.getAiStreamUrl(boardId, token));
    es.addEventListener('ai_progress', (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent<string>).data) as AiProgressEvent;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === data.jobId);
          if (!exists) {
            void loadJobs();
            return prev;
          }
          return prev.map((j) =>
            j.id === data.jobId
              ? {
                  ...j,
                  status: data.status,
                  progress: data.progress,
                  result: data.result ?? j.result,
                  error: data.error ?? j.error,
                }
              : j,
          );
        });

        if (data.status === 'completed') {
          if (data.commentsAdded) {
            onCommentsAdded();
          }
          if (data.result?.undoOps && !data.result.undone) {
            onUndoableJobCompleted(data.jobId, data.type);
          }
        }
      } catch {
        // Ignore malformed SSE event
      }
    });

    return () => {
      es.close();
    };
  }, [boardId, token, loadJobs, onCommentsAdded, onUndoableJobCompleted]);

  // Polling fallback while any job is queued/running
  useEffect(() => {
    const hasInflight = jobs.some(
      (j) => j.status === 'queued' || j.status === 'running',
    );
    if (!hasInflight) return;
    const id = setInterval(() => {
      void loadJobs();
    }, 1500);
    return () => clearInterval(id);
  }, [jobs, loadJobs]);

  const triggerJob = async (type: AiJobType, prompt?: string) => {
    if (!canEdit) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createAiJob(
        boardId,
        {
          type,
          ...(prompt ? { prompt } : {}),
          ...(type === 'cluster' && selectedIds.length > 0 ? { selectedIds } : {}),
          originX: Math.round(viewportCenter.x - 200),
          originY: Math.round(viewportCenter.y - 120),
        },
        token,
      );
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start AI job');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUndo = async (jobId: string) => {
    setUndoNotice(null);
    try {
      const res = await api.undoAiJob(boardId, jobId, token);
      if (res.conflicts.length > 0) {
        setUndoNotice(
          `Reverted ${res.revertedIds.length} item(s); preserved ${res.conflicts.length} item(s) edited by collaborators.`,
        );
      }
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Undo failed');
    }
  };

  const handleRedo = async (jobId: string) => {
    try {
      await api.redoAiJob(boardId, jobId, token);
      await loadJobs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Redo failed');
    }
  };

  const latestSummaryJob = jobs.find(
    (j) => j.type === 'summary' && j.status === 'completed' && j.result?.summary,
  );

  return (
    <aside className="w-96 bg-white border-l border-slate-200 flex flex-col h-full z-20 shadow-lg">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-indigo-600" />
          <h2 className="font-bold text-sm text-slate-900">AI Facilitator</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md text-slate-400 hover:text-slate-600 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-4 space-y-3 border-b border-slate-200 bg-slate-50/60">
        {!canEdit && (
          <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
            Only board Owners and Editors can invoke AI actions.
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs">
            {error}
          </div>
        )}

        {undoNotice && (
          <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
            {undoNotice}
          </div>
        )}

        {/* Cluster */}
        <button
          type="button"
          disabled={!canEdit || submitting}
          onClick={() => void triggerJob('cluster')}
          className="w-full py-2 px-3 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50 disabled:opacity-50 text-left flex items-center justify-between cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Layers className="w-4 h-4 text-indigo-600" />
            <div>
              <div className="text-xs font-bold text-slate-900">
                Cluster Stickies
              </div>
              <div className="text-[11px] text-slate-500">
                {selectedIds.length > 0
                  ? `${selectedIds.length} selected object(s)`
                  : 'All sticky notes on board'}
              </div>
            </div>
          </div>
          <span className="text-[11px] font-semibold text-indigo-600">Run</span>
        </button>

        {/* Diagram */}
        <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-2">
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-indigo-600" />
            <span className="text-xs font-bold text-slate-900">
              Text to Diagram
            </span>
          </div>
          <div className="flex gap-1.5">
            <input
              type="text"
              value={diagramPrompt}
              onChange={(e) => setDiagramPrompt(e.target.value)}
              placeholder="e.g. draw a URL shortener architecture"
              className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="button"
              disabled={!canEdit || submitting || !diagramPrompt.trim()}
              onClick={() => {
                void triggerJob('diagram', diagramPrompt.trim());
                setDiagramPrompt('');
              }}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
            >
              Generate
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              setDiagramPrompt('draw the architecture of a URL shortener')
            }
            className="text-[11px] text-indigo-600 hover:underline cursor-pointer"
          >
            Try: &ldquo;URL shortener architecture&rdquo;
          </button>
        </div>

        {/* Summary & Critique */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!canEdit || submitting}
            onClick={() => void triggerJob('summary')}
            className="py-2 px-3 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/50 disabled:opacity-50 text-left flex items-center gap-2 cursor-pointer"
          >
            <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
            <div>
              <div className="text-xs font-bold text-slate-900">Summarize</div>
              <div className="text-[10px] text-slate-500">Themes &amp; actions</div>
            </div>
          </button>

          <button
            type="button"
            disabled={!canEdit || submitting}
            onClick={() => void triggerJob('critique')}
            className="py-2 px-3 rounded-xl bg-white border border-slate-200 hover:border-amber-300 hover:bg-amber-50/50 disabled:opacity-50 text-left flex items-center gap-2 cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            <div>
              <div className="text-xs font-bold text-slate-900">Critique</div>
              <div className="text-[10px] text-slate-500">Design review</div>
            </div>
          </button>
        </div>
      </div>

      {/* Latest Structured Summary Card */}
      {latestSummaryJob?.result?.summary && (
        <div className="m-3 p-3 rounded-xl border border-emerald-200 bg-emerald-50/60 space-y-2 text-xs">
          <div className="font-bold text-emerald-900">
            {latestSummaryJob.result.summary.title}
          </div>
          <div>
            <div className="font-semibold text-emerald-800">Key Themes</div>
            <ul className="list-disc pl-4 text-slate-700">
              {latestSummaryJob.result.summary.keyThemes.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          </div>
          <div>
            <div className="font-semibold text-emerald-800">Action Items</div>
            <ul className="list-disc pl-4 text-slate-700">
              {latestSummaryJob.result.summary.actionItems.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Jobs Progress & Undo Feed */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
          AI Activity Feed
        </div>
        {jobs.length === 0 ? (
          <div className="text-xs text-slate-400 text-center py-6">
            No AI jobs run yet on this board.
          </div>
        ) : (
          jobs.map((job) => {
            const hasUndoable = Boolean(
              job.status === 'completed' &&
                job.result?.undoOps &&
                (job.result.undoOps.createdIds.length > 0 ||
                  Object.keys(job.result.undoOps.updatedBefore).length > 0),
            );
            return (
              <div
                key={job.id}
                className="p-3 rounded-xl border border-slate-200 bg-white space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold uppercase text-slate-800">
                    {job.type}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {job.result?.provider && (
                      <span
                        title={
                          job.result.provider === 'fallback' &&
                          job.result.fallback_reason
                            ? `Fallback reason: ${job.result.fallback_reason}`
                            : undefined
                        }
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          job.result.provider === 'gemini'
                            ? 'bg-indigo-100 text-indigo-700'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {job.result.provider === 'gemini'
                          ? 'Gemini'
                          : 'Heuristic Fallback'}
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        job.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-700'
                          : job.status === 'failed'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-amber-100 text-amber-700'
                      }`}
                    >
                      {job.status} ({job.progress}%)
                    </span>
                  </div>
                </div>

                {(job.status === 'queued' || job.status === 'running') && (
                  <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 transition-all duration-300"
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                )}

                {job.result?.provider === 'fallback' &&
                  job.result.fallback_reason && (
                    <div className="text-[11px] text-slate-500">
                      Fallback reason:{' '}
                      <span className="font-mono">
                        {job.result.fallback_reason}
                      </span>
                    </div>
                  )}

                {job.error && (
                  <div className="text-[11px] text-rose-600">{job.error}</div>
                )}

                {job.type === 'critique' &&
                  job.status === 'completed' &&
                  job.result?.commentsCreated !== undefined && (
                    <div className="text-[11px] text-amber-700 font-medium">
                      Added {job.result.commentsCreated} critique comment thread(s). Check the Comments panel.
                    </div>
                  )}

                {hasUndoable && canEdit && (
                  <div className="flex gap-2">
                    {!job.result?.undone ? (
                      <button
                        type="button"
                        onClick={() => void handleUndo(job.id)}
                        className="flex-1 py-1.5 px-2.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Undo AI Action
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRedo(job.id)}
                        className="flex-1 py-1.5 px-2.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-semibold text-indigo-700 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" />
                        Redo AI Action
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
