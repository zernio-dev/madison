/**
 * Structured JSON logs, one line per call. Keys, tokens and emails in a message or an error are masked, and the values of a failed query are left
 * out (`errorForLog`). The other fields are written as they are: never give one a secret or a person's text.
 */

import { errorForLog } from '@madison/errors';

type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL';

interface LogContext {
  error?: unknown;
  [key: string]: unknown;
}

function contextOf(context: LogContext): Record<string, unknown> {
  const { error, ...rest } = context;
  if (error === undefined) return rest;
  const fields: Record<string, unknown> = {};
  if (error instanceof Error) {
    fields.errorMessage = errorForLog(error.message);
    fields.errorType = error.constructor?.name || 'Error';
    fields.errorStack = errorForLog(error);
    const cause = error.cause as { message?: unknown; code?: unknown } | undefined;
    if (cause && typeof cause.message === 'string') {
      fields.errorCause = errorForLog(cause.message, 300);
      if (typeof cause.code === 'string') fields.errorCauseCode = cause.code;
    }
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') fields.statusCode = status;
  } else {
    fields.errorMessage = errorForLog(error);
  }
  return { ...fields, ...rest };
}

function output(level: LogLevel, message: string, context: LogContext = {}) {
  const line: Record<string, unknown> = {
    level,
    message: errorForLog(message, 5_000),
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
  };
  for (const [key, value] of Object.entries(contextOf(context))) {
    line[key in line ? `context${key[0]!.toUpperCase()}${key.slice(1)}` : key] = value;
  }
  const text = JSON.stringify(line);
  if (level === 'DEBUG' || level === 'INFO') console.log(text);
  else if (level === 'WARN') console.warn(text);
  else console.error(text);
}

export const logger = {
  debug(message: string, context?: LogContext) {
    if (process.env.LOG_LEVEL === 'DEBUG') output('DEBUG', message, context);
  },
  info: (message: string, context?: LogContext) => output('INFO', message, context),
  warn: (message: string, context?: LogContext) => output('WARN', message, context),
  error: (message: string, context?: LogContext) => output('ERROR', message, context),
  critical: (message: string, context?: LogContext) => output('CRITICAL', message, context),
};
