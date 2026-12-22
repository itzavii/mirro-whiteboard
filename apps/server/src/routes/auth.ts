import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { LoginSchema, RegisterSchema } from '@mirro/shared';
import { pool } from '../db/pool.js';
import { authenticate } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import { signAuthToken } from '../utils/jwt.js';
import { parseBody } from '../utils/validation.js';

export const authRouter = Router();

const authRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.AUTH_RATE_LIMIT_MAX ?? 120) || 120,
  message: 'Too many authentication requests, please slow down.',
});

authRouter.use(authRateLimiter);

authRouter.post('/register', async (req, res, next) => {
  try {
    const body = parseBody(RegisterSchema, req.body, res);
    if (!body) return;

    const email = body.email.toLowerCase().trim();
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [
      email,
    ]);
    if (existing.rowCount && existing.rowCount > 0) {
      res.status(409).json({ error: 'Email is already registered' });
      return;
    }

    const passwordHash = await bcrypt.hash(body.password, 10);
    const result = await pool.query<{
      id: string;
      email: string;
      name: string;
      created_at: Date;
    }>(
      `INSERT INTO users (email, name, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, name, created_at`,
      [email, body.name.trim(), passwordHash],
    );

    const user = result.rows[0];
    const token = signAuthToken(user);
    res.status(201).json({ user, token });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const body = parseBody(LoginSchema, req.body, res);
    if (!body) return;

    const email = body.email.toLowerCase().trim();
    const result = await pool.query<{
      id: string;
      email: string;
      name: string;
      password_hash: string;
      created_at: Date;
    }>(
      'SELECT id, email, name, password_hash, created_at FROM users WHERE email = $1',
      [email],
    );

    if (result.rowCount === 0) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const row = result.rows[0];
    const valid = await bcrypt.compare(body.password, row.password_hash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const user = {
      id: row.id,
      email: row.email,
      name: row.name,
      created_at: row.created_at,
    };
    const token = signAuthToken(user);
    res.json({ user, token });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});
