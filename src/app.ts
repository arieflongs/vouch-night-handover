import { Hono } from 'hono';
import { env } from 'hono/adapter';
import { parseFallbackModels, type LlmGenerator } from './gemini';
import { generateHandover } from './handover';
import { logStructured } from './logger';
import { CLIENT_APP_JS, renderIndexHtml, SECURITY_HEADERS } from './ui';
import {
  GroundingVerificationError,
  HandoverGenerationError,
  HandoverRequestSchema,
} from './types';

export const MAX_BODY_BYTES = 512 * 1024;

export type AppBindings = {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_FALLBACK_MODELS?: string;
};

function sanitizeGenerationErrorMessage(err: HandoverGenerationError): string {
  switch (err.code) {
    case 'LLM_TIMEOUT':
      return 'Handover generation timed out. Please retry in a moment.';
    case 'MISSING_API_KEY':
      return 'Handover generation service is not configured.';
    case 'LLM_UPSTREAM_ERROR':
    case 'LLM_NETWORK_ERROR':
    case 'LLM_INVALID_OUTPUT':
      return 'AI generation service is temporarily unavailable. Please retry in a moment.';
    default:
      return 'Handover generation failed. Please retry in a moment.';
  }
}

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

    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader) {
      const parsedLength = Number(contentLengthHeader);
      if (Number.isFinite(parsedLength) && parsedLength > MAX_BODY_BYTES) {
        logStructured(
          {
            requestId,
            stage: 'body_limit',
            why: 'payload_too_large',
            contentLength: parsedLength,
            maxBytes: MAX_BODY_BYTES,
            durationMs: Date.now() - startMs,
          },
          'warn',
        );
        return c.json(
          {
            error: 'Request body too large (max 512 KiB)',
            code: 'PAYLOAD_TOO_LARGE',
            requestId,
          },
          413,
        );
      }
    }

    let rawText: string;
    try {
      rawText = await c.req.text();
    } catch {
      logStructured(
        {
          requestId,
          stage: 'read_body',
          why: 'unreadable_body',
          durationMs: Date.now() - startMs,
        },
        'warn',
      );
      return c.json(
        { error: 'Unable to read request body', code: 'BAD_REQUEST', requestId },
        400,
      );
    }

    const byteLength = new TextEncoder().encode(rawText).byteLength;
    if (byteLength > MAX_BODY_BYTES) {
      logStructured(
        {
          requestId,
          stage: 'body_limit',
          why: 'payload_too_large',
          byteLength,
          maxBytes: MAX_BODY_BYTES,
          durationMs: Date.now() - startMs,
        },
        'warn',
      );
      return c.json(
        {
          error: 'Request body too large (max 512 KiB)',
          code: 'PAYLOAD_TOO_LARGE',
          requestId,
        },
        413,
      );
    }

    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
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
        fallbackModels:
          runtimeEnv.GEMINI_FALLBACK_MODELS !== undefined
            ? parseFallbackModels(runtimeEnv.GEMINI_FALLBACK_MODELS)
            : undefined,
        timeoutMs: options.timeoutMs,
        requestId,
      });
      return c.json(response, 200);
    } catch (err) {
      if (err instanceof HandoverGenerationError) {
        return c.json(
          { error: sanitizeGenerationErrorMessage(err), code: err.code, requestId },
          err.httpStatus,
        );
      }
      if (err instanceof GroundingVerificationError) {
        return c.json(
          {
            error:
              'Generated handover failed grounding verification and was blocked for safety. Please retry.',
            code: err.code,
            requestId,
          },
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
