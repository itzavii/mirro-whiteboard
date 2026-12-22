import { Router } from 'express';
import { CreateCommentSchema, UpdateCommentSchema } from '@mirro/shared';
import { pool } from '../db/pool.js';
import { authenticate, requireBoardRole } from '../middleware/auth.js';
import { parseBody } from '../utils/validation.js';

export const commentsRouter = Router();

commentsRouter.use(authenticate);

interface MemberRow {
  user_id: string;
  name: string;
  email: string;
  role: string;
}

function findMentionedUserIds(body: string, members: MemberRow[]): string[] {
  const tokens = Array.from(body.matchAll(/@([^\s,;!?()[\]{}]+)/g)).map((m) =>
    m[1].toLowerCase(),
  );
  if (tokens.length === 0) return [];

  const bodyLower = body.toLowerCase();
  const matched = new Set<string>();

  for (const member of members) {
    const emailLower = member.email.toLowerCase();
    const emailLocal = emailLower.split('@')[0];
    const nameLower = member.name.toLowerCase();
    const nameParts = nameLower.split(/\s+/).filter(Boolean);
    const nameCompact = nameLower.replace(/\s+/g, '');

    if (bodyLower.includes(`@${nameLower}`)) {
      matched.add(member.user_id);
      continue;
    }

    for (const token of tokens) {
      if (
        token === emailLower ||
        token === emailLocal ||
        token === nameCompact ||
        nameParts.includes(token)
      ) {
        matched.add(member.user_id);
        break;
      }
    }
  }

  return Array.from(matched);
}

commentsRouter.get(
  '/:board_id/comments',
  requireBoardRole(['owner', 'editor', 'commenter', 'viewer']),
  async (req, res, next) => {
    try {
      const result = await pool.query<{
        id: string;
        board_id: string;
        object_id: string | null;
        author_id: string;
        author_name: string;
        author_email: string;
        body: string;
        mentions: string[];
        resolved: boolean;
        created_at: Date;
      }>(
        `SELECT c.id, c.board_id, c.object_id, c.author_id,
                u.name AS author_name, u.email AS author_email,
                c.body, c.mentions, c.resolved, c.created_at
         FROM comments c
         JOIN users u ON u.id = c.author_id
         WHERE c.board_id = $1
         ORDER BY c.created_at ASC`,
        [req.params.board_id],
      );

      res.json({
        comments: result.rows.map((r) => ({
          ...r,
          mentions: Array.isArray(r.mentions) ? r.mentions : [],
          created_at: r.created_at.toISOString(),
        })),
      });
    } catch (err) {
      next(err);
    }
  },
);

commentsRouter.post(
  '/:board_id/comments',
  requireBoardRole(['owner', 'editor', 'commenter']),
  async (req, res, next) => {
    const client = await pool.connect();
    try {
      const body = parseBody(CreateCommentSchema, req.body, res);
      if (!body) return;

      const boardId = req.params.board_id;
      const membersRes = await client.query<MemberRow>(
        `SELECT bm.user_id, u.name, u.email, bm.role
         FROM board_members bm
         JOIN users u ON u.id = bm.user_id
         WHERE bm.board_id = $1`,
        [boardId],
      );

      const mentionedUserIds = findMentionedUserIds(body.body, membersRes.rows);

      await client.query('BEGIN');
      const commentRes = await client.query<{
        id: string;
        board_id: string;
        object_id: string | null;
        author_id: string;
        body: string;
        mentions: string[];
        resolved: boolean;
        created_at: Date;
      }>(
        `INSERT INTO comments (board_id, object_id, author_id, body, mentions)
         VALUES ($1, $2, $3, $4, $5::jsonb)
         RETURNING id, board_id, object_id, author_id, body, mentions, resolved, created_at`,
        [
          boardId,
          body.object_id ?? null,
          req.user!.id,
          body.body,
          JSON.stringify(mentionedUserIds),
        ],
      );

      const comment = commentRes.rows[0];
      const snippet = body.body.length > 100 ? `${body.body.slice(0, 97)}...` : body.body;
      const notificationMsg = `${req.user!.name} mentioned you: "${snippet}"`;

      for (const targetUserId of mentionedUserIds) {
        await client.query(
          `INSERT INTO notifications (user_id, board_id, comment_id, message)
           VALUES ($1, $2, $3, $4)`,
          [targetUserId, boardId, comment.id, notificationMsg],
        );
      }

      await client.query('COMMIT');

      res.status(201).json({
        comment: {
          ...comment,
          author_name: req.user!.name,
          author_email: req.user!.email,
          mentions: mentionedUserIds,
          created_at: comment.created_at.toISOString(),
        },
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      next(err);
    } finally {
      client.release();
    }
  },
);

commentsRouter.patch(
  '/:board_id/comments/:comment_id',
  requireBoardRole(['owner', 'editor', 'commenter']),
  async (req, res, next) => {
    try {
      const body = parseBody(UpdateCommentSchema, req.body ?? {}, res);
      if (!body) return;

      const updated = await pool.query<{
        id: string;
        board_id: string;
        object_id: string | null;
        author_id: string;
        body: string;
        mentions: string[];
        resolved: boolean;
        created_at: Date;
      }>(
        `UPDATE comments
         SET resolved = COALESCE($1, NOT resolved)
         WHERE id = $2 AND board_id = $3
         RETURNING id, board_id, object_id, author_id, body, mentions, resolved, created_at`,
        [body.resolved ?? null, req.params.comment_id, req.params.board_id],
      );

      if (updated.rowCount === 0) {
        res.status(404).json({ error: 'Comment not found' });
        return;
      }

      const row = updated.rows[0];
      const authorRes = await pool.query<{ name: string; email: string }>(
        'SELECT name, email FROM users WHERE id = $1',
        [row.author_id],
      );

      res.json({
        comment: {
          ...row,
          author_name: authorRes.rows[0]?.name ?? 'Unknown',
          author_email: authorRes.rows[0]?.email ?? '',
          mentions: Array.isArray(row.mentions) ? row.mentions : [],
          created_at: row.created_at.toISOString(),
        },
      });
    } catch (err) {
      next(err);
    }
  },
);
