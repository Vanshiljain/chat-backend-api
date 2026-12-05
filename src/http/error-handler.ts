import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from './errors.js';

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(AppError.notFound(`Route ${req.method} ${req.path} not found`));
};

export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  const error = toAppError(err);
  if (error.status >= 500) {
    req.log.error({ err }, 'Unhandled error');
  }
  res.status(error.status).json({
    error: {
      code: error.code,
      message: error.message,
      ...(error.details && { details: error.details }),
    },
  });
};

function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  // Errors raised by express.json() carry a `type` and an HTTP `status`.
  if (isBodyParserError(err)) {
    switch (err.type) {
      case 'entity.parse.failed':
        return AppError.validation('Request body is not valid JSON');
      case 'entity.too.large':
        return new AppError('PAYLOAD_TOO_LARGE', 'Request body is too large');
    }
    if (err.status < 500) return AppError.validation(err.message);
  }

  return new AppError('INTERNAL_ERROR', 'Internal server error');
}

function isBodyParserError(err: unknown): err is { type: string; status: number; message: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    typeof err.type === 'string' &&
    'status' in err &&
    typeof err.status === 'number'
  );
}
