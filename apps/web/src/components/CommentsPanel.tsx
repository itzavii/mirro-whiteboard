import React, { useMemo, useState } from 'react';
import { CheckCircle2, Circle, MessageSquare, Send, X } from 'lucide-react';
import type {
  BoardComment,
  BoardMemberSummary,
  BoardRole,
} from '@mirro/shared';
import { api } from '../lib/api';

interface CommentsPanelProps {
  boardId: string;
  token: string;
  role: BoardRole;
  comments: BoardComment[];
  members: BoardMemberSummary[];
  selectedObjectId: string | null;
  onCommentsChanged: () => void;
  onCommentCreated?: () => void;
  onClose: () => void;
}

export const CommentsPanel: React.FC<CommentsPanelProps> = ({
  boardId,
  token,
  role,
  comments,
  members,
  selectedObjectId,
  onCommentsChanged,
  onCommentCreated,
  onClose,
}) => {
  const [body, setBody] = useState('');
  const [attachToSelected, setAttachToSelected] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canComment = role === 'owner' || role === 'editor' || role === 'commenter';

  // Detect active @mention query at end of text
  const mentionQuery = useMemo(() => {
    const match = /(?:^|\s)@([^\s]*)$/.exec(body);
    return match ? match[1].toLowerCase() : null;
  }, [body]);

  const matchingMembers = useMemo(() => {
    if (mentionQuery === null) return [];
    return members
      .filter(
        (m) =>
          m.name.toLowerCase().includes(mentionQuery) ||
          m.email.toLowerCase().includes(mentionQuery),
      )
      .slice(0, 5);
  }, [members, mentionQuery]);

  const insertMention = (member: BoardMemberSummary) => {
    const handle = member.name.includes(' ')
      ? member.email.split('@')[0]
      : member.name;
    setBody((prev) => prev.replace(/@([^\s]*)$/, `@${handle} `));
  };

  const submitComment = async () => {
    if (!body.trim() || !canComment || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.createComment(
        boardId,
        body.trim(),
        attachToSelected ? selectedObjectId : null,
        token,
      );
      setBody('');
      onCommentsChanged();
      onCommentCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to post comment');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitComment();
  };

  const handleToggleResolved = async (comment: BoardComment) => {
    if (!canComment) return;
    try {
      await api.updateComment(boardId, comment.id, !comment.resolved, token);
      onCommentsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update comment');
    }
  };

  const visibleComments = comments.filter((c) => showResolved || !c.resolved);

  return (
    <aside className="w-84 bg-white border-l border-slate-200 flex flex-col h-full min-h-0 shrink-0 z-20 shadow-lg">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-4 h-4 text-indigo-600" />
          <h2 className="font-bold text-sm text-slate-900">
            Comments ({comments.filter((c) => !c.resolved).length})
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-[11px] text-slate-500 flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={showResolved}
              onChange={(e) => setShowResolved(e.target.checked)}
            />
            Resolved
          </label>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-600 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {visibleComments.length === 0 ? (
          <div className="text-xs text-slate-500 text-center py-8">
            No open comments yet. Mention teammates with <span className="font-semibold">@name</span>!
          </div>
        ) : (
          visibleComments.map((c) => {
            const isSelectedObj =
              selectedObjectId && c.object_id === selectedObjectId;
            return (
              <div
                key={c.id}
                className={`p-3 rounded-xl border text-xs space-y-1.5 ${
                  c.resolved
                    ? 'bg-slate-50 border-slate-200 opacity-65'
                    : isSelectedObj
                      ? 'bg-indigo-50/70 border-indigo-300'
                      : 'bg-white border-slate-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900 truncate">
                    {c.author_name}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {c.object_id && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-600">
                        Object
                      </span>
                    )}
                    {canComment && (
                      <button
                        type="button"
                        onClick={() => handleToggleResolved(c)}
                        title={c.resolved ? 'Reopen thread' : 'Resolve thread'}
                        className="text-slate-400 hover:text-emerald-600 cursor-pointer"
                      >
                        {c.resolved ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        ) : (
                          <Circle className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">
                  {c.body}
                </p>
                <div className="text-[10px] text-slate-400">
                  {new Date(c.created_at).toLocaleString()}
                </div>
              </div>
            );
          })
        )}
      </div>

      {canComment ? (
        <form
          onSubmit={handleSubmit}
          className="p-3 border-t border-slate-200 space-y-2 relative bg-slate-50/60"
        >
          {matchingMembers.length > 0 && (
            <div className="absolute bottom-full left-3 right-3 mb-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden z-30">
              {matchingMembers.map((m) => (
                <button
                  key={m.user_id}
                  type="button"
                  onClick={() => insertMention(m)}
                  className="w-full px-3 py-2 text-left text-xs hover:bg-indigo-50 flex items-center justify-between cursor-pointer"
                >
                  <span className="font-semibold text-slate-800">{m.name}</span>
                  <span className="text-slate-400 text-[11px]">{m.email}</span>
                </button>
              ))}
            </div>
          )}

          {selectedObjectId && (
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={attachToSelected}
                onChange={(e) => setAttachToSelected(e.target.checked)}
              />
              Attach to selected object
            </label>
          )}

          {error && (
            <div className="text-[11px] text-rose-600 font-medium">{error}</div>
          )}

          <div className="flex gap-2">
            <textarea
              rows={2}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (matchingMembers.length > 0) {
                    insertMention(matchingMembers[0]);
                  } else {
                    void submitComment();
                  }
                }
              }}
              placeholder="Write a comment (@ to mention, Enter to send)..."
              className="flex-1 px-2.5 py-2 rounded-lg border border-slate-200 bg-white text-xs resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              disabled={submitting || !body.trim()}
              className="px-3 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white flex items-center justify-center cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      ) : (
        <div className="p-3 border-t border-slate-200 text-[11px] text-slate-500 text-center">
          Viewers can read comments but cannot post.
        </div>
      )}
    </aside>
  );
};
