import { NextFunction, Request, Response } from 'express';
import { BoardRole } from '@mirro/shared';
import { pool } from '../db/pool.js';
import { verifyAuthToken } from '../utils/jwt.js';
import { isValidUuid } from '../utils/validation.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      boardRole?: BoardRole;
    }
  }
}

export async function authenticate(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: missing Bearer token' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: empty token' });
    return;
  }

  try {
    const claims = verifyAuthToken(token);
    const result = await pool.query<AuthenticatedUser>(
      'SELECT id, email, name FROM users WHERE id = $1',
      [claims.sub],
    );
    if (result.rowCount === 0) {
      res.status(401).json({ error: 'Unauthorized: user not found' });
      return;
    }
    req.user = result.rows[0];
    next();
  } catch {
    res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
  }
}

export async function authenticateSse(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  const queryToken =
    typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token =
    header && header.startsWith('Bearer ')
      ? header.slice('Bearer '.length).trim()
      : queryToken;

  if (!token) {
    res.status(401).json({ error: 'Unauthorized: missing token' });
    return;
  }

  try {
    const claims = verifyAuthToken(token);
    const result = await pool.query<AuthenticatedUser>(
      'SELECT id, email, name FROM users WHERE id = $1',
      [claims.sub],
    );
    if (result.rowCount === 0) {
      res.status(401).json({ error: 'Unauthorized: user not found' });
      return;
    }
    req.user = result.rows[0];
    next();
  } catch {
    res.status(401).json({ error: 'Unauthorized: invalid or expired token' });
  }
}

export function requireBoardRole(allowedRoles: BoardRole[]) {
  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const boardId = req.params.board_id ?? req.params.boardId;
    if (!boardId || !isValidUuid(boardId)) {
      res.status(400).json({ error: 'Invalid board_id' });
      return;
    }

    try {
      const memberResult = await pool.query<{ role: BoardRole }>(
        'SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2',
        [boardId, req.user.id],
      );

      if (memberResult.rowCount === 0) {
        const boardExists = await pool.query(
          'SELECT 1 FROM boards WHERE id = $1',
          [boardId],
        );
        if (boardExists.rowCount === 0) {
          res.status(404).json({ error: 'Board not found' });
          return;
        }
        res.status(403).json({ error: 'Forbidden: not a member of this board' });
        return;
      }

      const role = memberResult.rows[0].role;
      if (!allowedRoles.includes(role)) {
        res.status(403).json({
          error: `Forbidden: requires one of [${allowedRoles.join(', ')}]`,
        });
        return;
      }

      req.boardRole = role;
      next();
    } catch (err) {
      next(err);
    }
  };
}
