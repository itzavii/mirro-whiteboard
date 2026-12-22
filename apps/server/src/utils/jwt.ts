import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export interface JwtUserPayload {
  sub: string;
  email: string;
  name: string;
}

export function signAuthToken(user: {
  id: string;
  email: string;
  name: string;
}): string {
  const payload: JwtUserPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
  };
  return jwt.sign(payload, config.jwtSecret, { expiresIn: '7d' });
}

export function verifyAuthToken(token: string): JwtUserPayload {
  const decoded = jwt.verify(token, config.jwtSecret);
  if (typeof decoded === 'string' || !decoded.sub) {
    throw new Error('Invalid token payload');
  }
  return decoded as JwtUserPayload;
}
