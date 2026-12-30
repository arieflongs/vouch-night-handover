import { z } from 'zod';
import { isValidCalendarDate, isValidIsoTimestamp, isValidTimezone } from './time';

export const HotelSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  timezone: z.string().trim().refine(isValidTimezone, {
    message: 'Invalid timezone (expected Z, ±HH:MM, or valid IANA timezone)',
  }),
  rooms: z.number().int().positive().optional(),
});

export const HotelEventSchema = z.object({
  id: z.string().trim().min(1),
  timestamp: z.string().refine(isValidIsoTimestamp, {
    message: 'Invalid ISO-8601 timestamp with explicit timezone offset',
  }),
  type: z.string().trim().min(1),
  room: z.string().nullable().optional(),
  guest: z.string().nullable().optional(),
  description: z.string(),
  status: z.string().trim().min(1),
});

export const HandoverRequestSchema = z.object({
  hotel: HotelSchema,
  events: z.array(HotelEventSchema).max(500, 'Too many events (max 500)'),
  proseText: z.string().max(200_000, 'proseText exceeds 200,000 characters'),
  morningDate: z.string().refine(isValidCalendarDate, {
    message: 'Invalid morningDate (expected valid YYYY-MM-DD)',
  }),
});

export const PrioritySchema = z.enum(['act', 'pending', 'fyi']);
export const ItemStateSchema = z.enum([
  'still_open',
  'newly_resolved',
  'new_tonight',
  'resolved_earlier',
]);

export const LlmHandoverItemSchema = z.object({
  text: z.string().trim().min(1),
  priority: PrioritySchema,
  state: ItemStateSchema,
  refs: z.array(z.string().trim().min(1)).min(1),
  flags: z.array(z.string().trim().min(1)).optional(),
});

export const LlmOutputSchema = z.object({
  items: z.array(LlmHandoverItemSchema),
  warnings: z.array(z.string()).default([]),
});

export type Hotel = z.infer<typeof HotelSchema>;
export type HotelEvent = z.infer<typeof HotelEventSchema>;
export type HandoverRequest = z.infer<typeof HandoverRequestSchema>;
export type Priority = z.infer<typeof PrioritySchema>;
export type ItemState = z.infer<typeof ItemStateSchema>;
export type LlmHandoverItem = z.infer<typeof LlmHandoverItemSchema>;
export type LlmOutput = z.infer<typeof LlmOutputSchema>;

export interface SourceRecord {
  kind: 'event' | 'prose';
  text: string;
  timestamp?: string;
  type?: string;
  room?: string | null;
  guest?: string | null;
  status?: string;
  sectionHeader?: string | null;
  shiftMorningDate?: string | null;
}

export interface HandoverItem {
  text: string;
  priority: Priority;
  state: ItemState;
  refs: string[];
  flags?: string[];
}

export interface HandoverResponse {
  morningDate: string;
  items: HandoverItem[];
  sources: Record<string, SourceRecord>;
  warnings: string[];
}

export type RegistryBucket = 'prior' | 'tonight' | 'undated';

export interface RegistryEntry {
  id: string;
  originalId?: string;
  kind: 'event' | 'prose';
  bucket: RegistryBucket;
  text: string;
  timestamp?: string;
  timestampMs?: number;
  type?: string;
  room?: string | null;
  guest?: string | null;
  status?: string;
  sectionHeader?: string | null;
  shiftMorningDate?: string | null;
}

export interface SourceRegistry {
  byId: Map<string, RegistryEntry>;
  events: RegistryEntry[];
  prose: RegistryEntry[];
  excludedFutureIds: Set<string>;
  excludedFutureProseCount: number;
  openRequiredEventIds: string[];
  warnings: string[];
}

export class HandoverGenerationError extends Error {
  readonly code: string;
  readonly httpStatus: 500 | 502 | 503 | 504;

  constructor(
    message: string,
    code: string,
    httpStatus: 500 | 502 | 503 | 504 = 502,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'HandoverGenerationError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class GroundingVerificationError extends Error {
  readonly code = 'GROUNDING_VERIFICATION_FAILED';
  readonly httpStatus = 502 as const;
  readonly details?: Record<string, unknown>;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'GroundingVerificationError';
    this.details = details;
  }
}
