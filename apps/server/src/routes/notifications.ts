import { Router } from 'express';
import { pool } from '../db/pool.js';
import { authenticate } from '../middleware/auth.js';
import { isValidUuid } from '../utils/validation.js';

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);

notificationsRouter.get('/', async (req, res, next) => {
  try {
    const result = await pool.query<{
      id: string;
      user_id: string;
      board_id: string;
      board_title: string;
      comment_id: string | null;
      message: string;
      read: boolean;
      created_at: Date;
    }>(
      `SELECT n.id, n.user_id, n.board_id, b.title AS board_title,
              n.comment_id, n.message, n.read, n.created_at
       FROM notifications n
       JOIN boards b ON b.id = n.board_id
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
       LIMIT 50`,
      [req.user!.id],
    );

    const notifications = result.rows.map((r) => ({
      ...r,
      created_at: r.created_at.toISOString(),
    }));
    const unread_count = notifications.filter((n) => !n.read).length;

    res.json({ notifications, unread_count });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch('/:id/read', async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!isValidUuid(id)) {
      res.status(400).json({ error: 'Invalid notification id' });
      return;
    }

    const result = await pool.query<{
      id: string;
      user_id: string;
      board_id: string;
      comment_id: string | null;
      message: string;
      read: boolean;
      created_at: Date;
    }>(
      `UPDATE notifications
       SET read = TRUE
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id, board_id, comment_id, message, read, created_at`,
      [id, req.user!.id],
    );

    if (result.rowCount === 0) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }

    const row = result.rows[0];
    res.json({
      notification: {
        ...row,
        created_at: row.created_at.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
});
