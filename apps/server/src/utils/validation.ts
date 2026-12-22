import { Response } from 'express';
import { z } from 'zod';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function parseBody<TOut, TIn = TOut>(
  schema: z.ZodType<TOut, z.ZodTypeDef, TIn>,
  body: unknown,
  res: Response,
): TOut | null {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: parsed.error.flatten(),
    });
    return null;
  }
  return parsed.data;
}
