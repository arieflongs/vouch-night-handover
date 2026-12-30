import type { ShiftWindow } from './time';
import {
  GroundingVerificationError,
  type HandoverItem,
  type HandoverRequest,
  type HandoverResponse,
  type LlmOutput,
  type Priority,
  type ItemState,
  type SourceRecord,
  type SourceRegistry,
} from './types';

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
  for (const requiredId of registry.openRequiredEventIds) {
    if (referencedIds.has(requiredId)) continue;
    const entry = registry.byId.get(requiredId);
    if (!entry) continue;

    recoveredIds.push(requiredId);
    referencedIds.add(requiredId);

    const roomLabel = entry.room ? `Room ${entry.room}` : 'Room unspecified';
    const guestLabel = entry.guest ? ` (${entry.guest})` : '';
    const statusLabel = entry.status ?? 'open';
    verifiedItems.push({
      text: `[Auto-recovered ${statusLabel} event] ${roomLabel}${guestLabel} — ${entry.type ?? 'event'}: ${entry.text}`,
      priority: 'pending',
      state: entry.bucket === 'tonight' ? 'new_tonight' : 'still_open',
      refs: [requiredId],
      flags: ['auto_recovered_coverage'],
    });
  }

  if (recoveredIds.length > 0) {
    verifierWarnings.push(
      `Coverage check recovered omitted unresolved/pending event(s): ${recoveredIds.join(', ')}.`,
    );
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
