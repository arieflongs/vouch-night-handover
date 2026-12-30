import { addDaysToDate, isValidCalendarDate, parseFixedOffsetMinutes, type ShiftWindow } from './time';
import {
  GroundingVerificationError,
  type HandoverItem,
  type HandoverRequest,
  type HandoverResponse,
  type LlmOutput,
  type Priority,
  type ItemState,
  type RegistryEntry,
  type SourceRecord,
  type SourceRegistry,
} from './types';

const TOKEN_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'was',
  'were',
  'are',
  'with',
  'from',
  'that',
  'this',
  'not',
  'has',
  'have',
  'had',
  'needs',
  'need',
  'room',
  'guest',
  'status',
  'update',
  'resolved',
  'unresolved',
  'pending',
  'could',
  'into',
  'after',
  'before',
  'overnight',
  'follow',
  'placed',
  'area',
]);

function extractTopicTokens(text: string): Set<string> {
  const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  const tokens = new Set<string>();
  for (const w of words) {
    if (!TOKEN_STOPWORDS.has(w)) {
      tokens.add(w);
    }
  }
  return tokens;
}

function findNewerMatchingResolvedEvent(
  target: RegistryEntry,
  events: RegistryEntry[],
): RegistryEntry | null {
  if (target.timestampMs === undefined) return null;
  const targetType = target.type?.trim().toLowerCase() ?? '';
  const targetRoom = target.room?.trim() || null;
  const targetTokens = extractTopicTokens(target.text);

  let latestMatch: RegistryEntry | null = null;

  for (const candidate of events) {
    if (candidate.id === target.id) continue;
    if (candidate.timestampMs === undefined || candidate.timestampMs <= target.timestampMs) {
      continue;
    }
    if (candidate.status?.trim().toLowerCase() !== 'resolved') continue;
    if ((candidate.type?.trim().toLowerCase() ?? '') !== targetType) continue;

    const candidateRoom = candidate.room?.trim() || null;
    let matched = false;
    if (targetRoom && candidateRoom) {
      matched = targetRoom === candidateRoom;
    } else {
      const candidateTokens = extractTopicTokens(candidate.text);
      let shared = 0;
      for (const tok of targetTokens) {
        if (candidateTokens.has(tok)) shared += 1;
      }
      matched = shared >= 2;
    }

    if (matched) {
      if (!latestMatch || candidate.timestampMs > (latestMatch.timestampMs ?? 0)) {
        latestMatch = candidate;
      }
    }
  }

  return latestMatch;
}

const PRIORITY_RANK: Record<Priority, number> = {
  act: 0,
  pending: 1,
  fyi: 2,
};

const STATE_RANK: Record<ItemState, number> = {
  still_open: 0,
  new_tonight: 1,
  newly_resolved: 2,
  resolved_earlier: 3,
};

const POST_MIDNIGHT_RELATIVE_RE = /\btomorrow(?:\s+morning)?\b|明天(?:一早|早上)?/i;

function getLocalHourAndDate(timestamp: string, timezone: string): { date: string; hour: number } | null {
  const ms = Date.parse(timestamp);
  if (!Number.isFinite(ms)) return null;

  const fixedOffset = parseFixedOffsetMinutes(timezone);
  if (fixedOffset !== null) {
    const shifted = new Date(ms + fixedOffset * 60000);
    const y = String(shifted.getUTCFullYear()).padStart(4, '0');
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return { date: `${y}-${m}-${d}`, hour: shifted.getUTCHours() };
  }

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms));
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = p.value;
    }
    const date = `${map.year}-${map.month}-${map.day}`;
    const hour = Number(map.hour);
    if (!isValidCalendarDate(date) || !Number.isFinite(hour)) return null;
    return { date, hour };
  } catch {
    return null;
  }
}

function isPostMidnightRelativeDateEvent(entry: RegistryEntry, timezone: string): { date: string; hour: number } | null {
  if (entry.kind !== 'event' || !entry.timestamp) return null;
  if (!POST_MIDNIGHT_RELATIVE_RE.test(entry.text)) return null;
  const local = getLocalHourAndDate(entry.timestamp, timezone);
  if (!local || local.hour >= 7) return null;
  return local;
}

function deduplicateStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function verifyAndHydrate(
  llmOutput: LlmOutput,
  registry: SourceRegistry,
  request: HandoverRequest,
  _window: ShiftWindow,
  _meta: { requestId: string },
): HandoverResponse {
  const verifierWarnings: string[] = [];
  const verifiedItems: HandoverItem[] = [];
  const strippedUnknownRefs: string[] = [];

  for (let idx = 0; idx < llmOutput.items.length; idx++) {
    const item = llmOutput.items[idx];
    const validRefs: string[] = [];
    const seenRefs = new Set<string>();

    for (const ref of item.refs) {
      if (registry.excludedFutureIds.has(ref)) {
        throw new GroundingVerificationError(
          `Temporal leak blocked: item[${idx}] referenced future source "${ref}" after shift cutoff`,
          { ref, itemIndex: idx, morningDate: request.morningDate },
        );
      }

      if (!registry.byId.has(ref)) {
        strippedUnknownRefs.push(ref);
        continue;
      }

      if (!seenRefs.has(ref)) {
        seenRefs.add(ref);
        validRefs.push(ref);
      }
    }

    if (validRefs.length === 0) {
      throw new GroundingVerificationError(
        `Ungrounded item blocked: item[${idx}] had no valid source refs`,
        { itemIndex: idx, originalRefs: item.refs },
      );
    }

    let state = item.state;
    // Deterministic temporal state guard: an item whose cited evidence is ALL from
    // prior nights cannot be "newly_resolved" or "new_tonight" for the current shift.
    const allRefsPrior = validRefs.every((ref) => registry.byId.get(ref)?.bucket === 'prior');
    if (allRefsPrior) {
      if (state === 'newly_resolved') {
        state = 'resolved_earlier';
      } else if (state === 'new_tonight') {
        state = 'still_open';
      }
    }

    const verifiedItem: HandoverItem = {
      text: item.text.trim(),
      priority: item.priority,
      state,
      refs: validRefs,
    };
    if (item.flags && item.flags.length > 0) {
      verifiedItem.flags = deduplicateStrings(item.flags);
    }
    verifiedItems.push(verifiedItem);
  }

  if (strippedUnknownRefs.length > 0) {
    const uniqueUnknown = deduplicateStrings(strippedUnknownRefs);
    verifierWarnings.push(
      `Verifier removed unknown source ref(s) not present in input: ${uniqueUnknown.join(', ')}.`,
    );
  }

  // Prompt-injection collapse sentinel: if open events exist, returning 0 items is unsafe.
  if (registry.openRequiredEventIds.length > 0 && verifiedItems.length === 0) {
    throw new GroundingVerificationError(
      'Handover output collapsed to zero items despite open unresolved/pending events in input',
      { openRequiredCount: registry.openRequiredEventIds.length },
    );
  }

  // Coverage safety net: ensure no unresolved/pending event within cutoff is silently dropped.
  const referencedIds = new Set<string>();
  for (const item of verifiedItems) {
    for (const ref of item.refs) {
      referencedIds.add(ref);
    }
  }

  const recoveredIds: string[] = [];
  const verifyResolutionIds: string[] = [];

  for (const requiredId of registry.openRequiredEventIds) {
    if (referencedIds.has(requiredId)) continue;
    const entry = registry.byId.get(requiredId);
    if (!entry) continue;

    const roomLabel = entry.room ? `Room ${entry.room}` : 'Room unspecified';
    const guestLabel = entry.guest ? ` (${entry.guest})` : '';
    const statusLabel = entry.status ?? 'open';
    const newerResolved = findNewerMatchingResolvedEvent(entry, registry.events);

    if (newerResolved) {
      verifyResolutionIds.push(`${requiredId}→${newerResolved.id}`);
      referencedIds.add(requiredId);
      referencedIds.add(newerResolved.id);
      verifiedItems.push({
        text: `[Verify prior resolution] ${roomLabel}${guestLabel} — ${entry.type ?? 'event'} (${requiredId}) has a newer resolved entry (${newerResolved.id}: ${newerResolved.text}). Verify resolved; omitted from model output.`,
        priority: 'fyi',
        state: newerResolved.bucket === 'tonight' ? 'newly_resolved' : 'resolved_earlier',
        refs: [requiredId, newerResolved.id],
        flags: ['auto_recovered_verify_resolution'],
      });
      continue;
    }

    recoveredIds.push(requiredId);
    referencedIds.add(requiredId);
    verifiedItems.push({
      text: `[Auto-recovered ${statusLabel} event] ${roomLabel}${guestLabel} — ${entry.type ?? 'event'}: ${entry.text}`,
      priority: 'pending',
      state: entry.bucket === 'tonight' ? 'new_tonight' : 'still_open',
      refs: [requiredId],
      flags: ['auto_recovered_coverage'],
    });
  }

  if (verifyResolutionIds.length > 0) {
    verifierWarnings.push(
      `Coverage check noticed omitted prior open event(s) with newer matching resolved entries; please verify resolution: ${verifyResolutionIds.join(', ')}.`,
    );
  }
  if (recoveredIds.length > 0) {
    verifierWarnings.push(
      `Coverage check recovered omitted unresolved/pending event(s): ${recoveredIds.join(', ')}.`,
    );
  }

  // Deterministic post-midnight relative-date guard:
  // Any event logged between 00:00 and 06:59 local time containing "tomorrow" / "明天"
  // has an inherently ambiguous calendar date (same calendar morning vs next morning).
  const ambiguousEventWarnings: string[] = [];
  const flaggedAmbiguousEventIds = new Set<string>();
  for (const item of verifiedItems) {
    for (const ref of item.refs) {
      const entry = registry.byId.get(ref);
      if (!entry) continue;
      const local = isPostMidnightRelativeDateEvent(entry, request.hotel.timezone);
      if (!local) continue;

      const flags = item.flags ? [...item.flags] : [];
      if (!flags.includes('ambiguous_date')) {
        flags.push('ambiguous_date');
        item.flags = flags;
      }

      if (!flaggedAmbiguousEventIds.has(ref)) {
        flaggedAmbiguousEventIds.add(ref);
        const nextDay = addDaysToDate(local.date, 1);
        ambiguousEventWarnings.push(
          `Ambiguous relative date in ${ref} (logged ${entry.timestamp} after midnight): "tomorrow" could mean ${local.date} morning (shift end) or ${nextDay} morning (literal next calendar day). Verify exact date with guest/PMS.`,
        );
      }
    }
  }
  if (ambiguousEventWarnings.length > 0) {
    verifierWarnings.push(...ambiguousEventWarnings);
  }

  // Action-first ordering (stable sort within equal priority/state).
  const orderedItems = verifiedItems
    .map((item, originalIndex) => ({ item, originalIndex }))
    .sort((a, b) => {
      const pDiff = PRIORITY_RANK[a.item.priority] - PRIORITY_RANK[b.item.priority];
      if (pDiff !== 0) return pDiff;
      const sDiff = STATE_RANK[a.item.state] - STATE_RANK[b.item.state];
      if (sDiff !== 0) return sDiff;
      return a.originalIndex - b.originalIndex;
    })
    .map((entry) => entry.item);

  // Hydrate sources strictly verbatim from original input registry records.
  const sources: Record<string, SourceRecord> = {};
  for (const item of orderedItems) {
    for (const ref of item.refs) {
      if (sources[ref]) continue;
      const entry = registry.byId.get(ref);
      if (!entry) continue;

      if (entry.kind === 'event') {
        sources[ref] = {
          kind: 'event',
          text: entry.text,
          timestamp: entry.timestamp,
          type: entry.type,
          room: entry.room ?? null,
          guest: entry.guest ?? null,
          status: entry.status,
        };
      } else {
        sources[ref] = {
          kind: 'prose',
          text: entry.text,
          sectionHeader: entry.sectionHeader ?? null,
          shiftMorningDate: entry.shiftMorningDate ?? null,
        };
      }
    }
  }

  const warnings = deduplicateStrings([
    ...registry.warnings,
    ...llmOutput.warnings,
    ...verifierWarnings,
  ]);

  return {
    morningDate: request.morningDate,
    items: orderedItems,
    sources,
    warnings,
  };
}
