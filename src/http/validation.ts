import type { z } from 'zod';
import { AppError } from './errors.js';

export function parse<S extends z.ZodType>(schema: S, input: unknown, label: string): z.output<S> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;

  const details = result.error.issues.map((issue) => ({
    path: [label, ...issue.path.map(String)].join('.'),
    message: issue.message,
  }));
  throw AppError.validation('Request validation failed', details);
}
