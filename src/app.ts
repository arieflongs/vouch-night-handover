import { Hono } from 'hono';
import { env } from 'hono/adapter';
import type { LlmGenerator } from './gemini';
import { generateHandover } from './handover';
import { logStructured } from './logger';
import { CLIENT_APP_JS, renderIndexHtml, SECURITY_HEADERS } from './ui';
import {
  GroundingVerificationError,
  HandoverGenerationError,
  HandoverRequestSchema,
} from './types';

export type AppBindings = {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
};

export interface CreateAppOptions {
  generator?: LlmGenerator;
  timeoutMs?: number;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<{ Bindings: AppBindings }>();

  app.use('*', async (c, next) => {
    await next();
    for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
      c.header(header, value);
    }
  });

  app.get('/health', (c) => c.json({ status: 'ok' }));

  app.get('/', (c) => c.html(renderIndexHtml()));

  app.get('/app.js', (c) =>
    c.body(CLIENT_APP_JS, 200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  );

  app.post('/handover', async (c) => {
    const requestId = crypto.randomUUID();
    const startMs = Date.now();

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      logStructured(
        {
          requestId,
          stage: 'parse_json',
          why: 'malformed_json',
          durationMs: Date.now() - startMs,
        },
        'warn',
      );
      return c.json(
        { error: 'Malformed JSON body', code: 'MALFORMED_JSON', requestId },
        400,
      );
    }

    const parsed = HandoverRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      logStructured(
        {
          requestId,
          stage: 'validate_input',
          why: 'validation_error',
          issueCount: parsed.error.issues.length,
          firstIssue: parsed.error.issues[0]?.path.join('.') || 'root',
          durationMs: Date.now() - startMs,
        },
        'warn',
      );
      return c.json(
        {
          error: 'Invalid request payload',
          code: 'VALIDATION_ERROR',
          details: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
          requestId,
        },
        400,
      );
    }

    const runtimeEnv = env<AppBindings>(c);
    try {
      const response = await generateHandover(parsed.data, {
        generator: options.generator,
        apiKey: runtimeEnv.GEMINI_API_KEY,
        model: runtimeEnv.GEMINI_MODEL,
        timeoutMs: options.timeoutMs,
        requestId,
      });
      return c.json(response, 200);
    } catch (err) {
      if (err instanceof HandoverGenerationError) {
        return c.json(
          { error: err.message, code: err.code, requestId },
          err.httpStatus,
        );
      }
      if (err instanceof GroundingVerificationError) {
        return c.json(
          { error: err.message, code: err.code, requestId },
          err.httpStatus,
        );
      }
      logStructured(
        {
          requestId,
          hotelId: parsed.data.hotel.id,
          morningDate: parsed.data.morningDate,
          stage: 'unhandled',
          why: 'internal_error',
          message: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startMs,
        },
        'error',
      );
      return c.json(
        { error: 'Internal server error', code: 'INTERNAL_ERROR', requestId },
        500,
      );
    }
  });

  return app;
}
