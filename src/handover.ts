import { createGeminiGenerator, type LlmGenerator } from './gemini';
import { logStructured } from './logger';
import { buildSourceRegistry } from './registry';
import { shiftWindowForMorning } from './time';
import {
  GroundingVerificationError,
  HandoverGenerationError,
  type HandoverRequest,
  type HandoverResponse,
} from './types';
import { verifyAndHydrate } from './verifier';

export interface GenerateHandoverOptions {
  generator?: LlmGenerator;
  apiKey?: string;
  model?: string;
  fallbackModels?: string[];
  timeoutMs?: number;
  requestId: string;
}

export async function generateHandover(
  request: HandoverRequest,
  options: GenerateHandoverOptions,
): Promise<HandoverResponse> {
  const startMs = Date.now();
  const baseLog = {
    requestId: options.requestId,
    hotelId: request.hotel.id,
    morningDate: request.morningDate,
    timezone: request.hotel.timezone,
  };

  if (request.events.length === 0 && request.proseText.trim() === '') {
    logStructured({
      ...baseLog,
      stage: 'empty_feed',
      durationMs: Date.now() - startMs,
      verificationStatus: 'skipped_empty',
    });
    return {
      morningDate: request.morningDate,
      items: [],
      sources: {},
      warnings: ['No input received; verify the feed.'],
    };
  }

  const window = shiftWindowForMorning(request.morningDate, request.hotel.timezone);
  const registry = buildSourceRegistry(request, window);

  if (registry.events.length === 0 && registry.prose.length === 0) {
    logStructured({
      ...baseLog,
      stage: 'all_filtered_future',
      excludedFutureEvents: registry.excludedFutureIds.size,
      excludedFutureProse: registry.excludedFutureProseCount,
      durationMs: Date.now() - startMs,
      verificationStatus: 'skipped_no_in_window_input',
    });
    return {
      morningDate: request.morningDate,
      items: [],
      sources: {},
      warnings: [
        'No events or log entries found on or before the shift cutoff; verify the morningDate and feed.',
      ],
    };
  }

  const generator =
    options.generator ??
    (options.apiKey?.trim()
      ? createGeminiGenerator({
          apiKey: options.apiKey.trim(),
          model: options.model,
          fallbackModels: options.fallbackModels,
          timeoutMs: options.timeoutMs,
        })
      : null);

  if (!generator) {
    logStructured(
      {
        ...baseLog,
        stage: 'config',
        durationMs: Date.now() - startMs,
        why: 'missing_gemini_api_key',
      },
      'error',
    );
    throw new HandoverGenerationError(
      'Server is missing GEMINI_API_KEY configuration',
      'MISSING_API_KEY',
      503,
    );
  }

  try {
    const llmResult = await generator.generate({
      request,
      registry,
      window,
      requestId: options.requestId,
    });

    const verified = verifyAndHydrate(
      llmResult.output,
      registry,
      request,
      window,
      { requestId: options.requestId },
    );

    logStructured({
      ...baseLog,
      stage: 'completed',
      model: llmResult.model,
      includedEvents: registry.events.length,
      excludedFutureEvents: registry.excludedFutureIds.size,
      includedProse: registry.prose.length,
      excludedFutureProse: registry.excludedFutureProseCount,
      openRequiredEvents: registry.openRequiredEventIds.length,
      outputItems: verified.items.length,
      outputSources: Object.keys(verified.sources).length,
      warningsCount: verified.warnings.length,
      rawTextLength: llmResult.rawTextLength,
      verificationStatus: 'passed',
      durationMs: Date.now() - startMs,
    });

    return verified;
  } catch (err) {
    const why =
      err instanceof GroundingVerificationError
        ? err.code
        : err instanceof HandoverGenerationError
          ? err.code
          : 'unexpected_error';
    logStructured(
      {
        ...baseLog,
        stage: err instanceof GroundingVerificationError ? 'verifier' : 'llm_generation',
        includedEvents: registry.events.length,
        excludedFutureEvents: registry.excludedFutureIds.size,
        includedProse: registry.prose.length,
        verificationStatus: 'failed',
        why,
        message: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startMs,
      },
      'error',
    );
    throw err;
  }
}
