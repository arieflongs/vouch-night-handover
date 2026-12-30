import {
  addDaysToDate,
  classifyTimestamp,
  isValidCalendarDate,
  type ShiftWindow,
} from './time';
import type {
  HandoverRequest,
  RegistryBucket,
  RegistryEntry,
  SourceRegistry,
} from './types';

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const MONTH_PATTERN = Object.keys(MONTHS).join('|');
const ISO_DATE_RE = /\b(\d{4}-\d{2}-\d{2})\b/g;
const DMY_RE = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?\\b`, 'gi');
const MDY_RE = new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?\\b`, 'gi');

function formatDateParts(year: number, month: number, day: number): string | null {
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return isValidCalendarDate(iso) ? iso : null;
}

interface ParsedDateToken {
  date: string;
  index: number;
}

function extractDatesFromText(text: string, referenceYear: number): ParsedDateToken[] {
  const tokens: ParsedDateToken[] = [];
  const usedRanges: Array<[number, number]> = [];

  const overlaps = (start: number, end: number): boolean =>
    usedRanges.some(([s, e]) => start < e && end > s);

  for (const match of text.matchAll(ISO_DATE_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (isValidCalendarDate(match[1])) {
      tokens.push({ date: match[1], index: start });
      usedRanges.push([start, end]);
    }
  }

  for (const match of text.matchAll(DMY_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(start, end)) continue;
    const day = Number(match[1]);
    const month = MONTHS[match[2].toLowerCase()];
    const year = match[3] ? Number(match[3]) : referenceYear;
    const iso = formatDateParts(year, month, day);
    if (iso) {
      tokens.push({ date: iso, index: start });
      usedRanges.push([start, end]);
    }
  }

  for (const match of text.matchAll(MDY_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (overlaps(start, end)) continue;
    const month = MONTHS[match[1].toLowerCase()];
    const day = Number(match[2]);
    const year = match[3] ? Number(match[3]) : referenceYear;
    const iso = formatDateParts(year, month, day);
    if (iso) {
      tokens.push({ date: iso, index: start });
      usedRanges.push([start, end]);
    }
  }

  return tokens.sort((a, b) => a.index - b.index);
}

export function parseProseHeaderMorningDate(
  header: string,
  referenceYear: number,
): string | null {
  const arrowParts = header.split(/\s*(?:→|->|to)\s*/i);
  if (arrowParts.length >= 2) {
    const secondDates = extractDatesFromText(arrowParts[arrowParts.length - 1], referenceYear);
    if (secondDates.length > 0) {
      return secondDates[secondDates.length - 1].date;
    }
  }

  const dates = extractDatesFromText(header, referenceYear);
  if (dates.length === 0) return null;
  if (dates.length >= 2) {
    return dates[dates.length - 1].date;
  }

  // Single date in header: if it says "night of <date>" without "morning",
  // the corresponding handover morning is the following day.
  if (/\bnight\s+of\b/i.test(header) && !/\bmorning\b/i.test(header)) {
    return addDaysToDate(dates[0].date, 1);
  }
  return dates[0].date;
}

interface ProseSection {
  header: string | null;
  shiftMorningDate: string | null;
  body: string;
}

function splitProseIntoSections(proseText: string, referenceYear: number): ProseSection[] {
  const headingRe = /^(#{2,6})\s+(.+?)\s*$/gm;
  const matches = [...proseText.matchAll(headingRe)];

  if (matches.length === 0) {
    return [
      {
        header: null,
        shiftMorningDate: null,
        body: proseText,
      },
    ];
  }

  const sections: ProseSection[] = [];
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const headerStart = match.index ?? 0;
    const bodyStart = headerStart + match[0].length;
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? proseText.length) : proseText.length;
    const header = match[2].trim();
    const body = proseText.slice(bodyStart, bodyEnd);
    sections.push({
      header,
      shiftMorningDate: parseProseHeaderMorningDate(header, referenceYear),
      body,
    });
  }

  return sections;
}

function isBoilerplateLine(trimmed: string): boolean {
  if (!trimmed) return true;
  if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) return true;
  if (/^#\s+/.test(trimmed)) return true;
  if (/^>/.test(trimmed)) return true;
  return false;
}

function extractVerbatimBlocks(sectionBody: string): string[] {
  const normalized = sectionBody.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];

  const flush = () => {
    const raw = current.join('\n').replace(/^\n+|\n+$/g, '');
    const trimmed = raw.trim();
    if (trimmed && !isBoilerplateLine(trimmed)) {
      blocks.push(raw.trim());
    }
    current = [];
  };

  const bulletRe = /^\s*(?:[-*•])\s+/;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^-{3,}$/.test(trimmed) || /^\*{3,}$/.test(trimmed)) {
      flush();
      continue;
    }
    if (bulletRe.test(line)) {
      flush();
      current.push(line);
      continue;
    }
    current.push(line);
  }
  flush();

  return blocks;
}

export interface ParsedProseResult {
  entries: RegistryEntry[];
  excludedFutureProseCount: number;
  warnings: string[];
}

export function parseProseEntries(
  proseText: string,
  morningDate: string,
  referenceYear: number,
): ParsedProseResult {
  if (!proseText || !proseText.trim()) {
    return { entries: [], excludedFutureProseCount: 0, warnings: [] };
  }

  const normalizedProse = proseText.replace(/\r\n/g, '\n');
  const sections = splitProseIntoSections(normalizedProse, referenceYear);
  const entries: RegistryEntry[] = [];
  const warnings: string[] = [];
  let excludedFutureProseCount = 0;
  let undatedCount = 0;
  let seq = 1;

  for (const section of sections) {
    const blocks = extractVerbatimBlocks(section.body);
    if (blocks.length === 0) continue;

    if (section.shiftMorningDate && section.shiftMorningDate > morningDate) {
      excludedFutureProseCount += blocks.length;
      continue;
    }

    const bucket: RegistryBucket = !section.shiftMorningDate
      ? 'undated'
      : section.shiftMorningDate === morningDate
        ? 'tonight'
        : 'prior';

    for (const block of blocks) {
      if (bucket === 'undated') undatedCount += 1;
      const id = `prose_${String(seq).padStart(3, '0')}`;
      seq += 1;
      entries.push({
        id,
        kind: 'prose',
        bucket,
        text: block,
        sectionHeader: section.header,
        shiftMorningDate: section.shiftMorningDate,
      });
    }
  }

  if (undatedCount > 0) {
    warnings.push(
      `Prose log contains ${undatedCount} undated entr${undatedCount === 1 ? 'y' : 'ies'}; included for review without confirmed shift cutoff date.`,
    );
  }

  return { entries, excludedFutureProseCount, warnings };
}

export function buildSourceRegistry(
  request: HandoverRequest,
  window: ShiftWindow,
): SourceRegistry {
  const warnings: string[] = [];
  const excludedFutureIds = new Set<string>();
  const byId = new Map<string, RegistryEntry>();

  const indexedEvents = request.events.map((event, index) => ({
    event,
    index,
    timestampMs: Date.parse(event.timestamp),
  }));

  const includedRaw: Array<{
    event: (typeof request.events)[number];
    timestampMs: number;
    bucket: 'prior' | 'tonight';
  }> = [];

  for (const item of indexedEvents) {
    const bucket = classifyTimestamp(item.timestampMs, window);
    if (bucket === 'future') {
      excludedFutureIds.add(item.event.id);
      continue;
    }
    includedRaw.push({
      event: item.event,
      timestampMs: item.timestampMs,
      bucket,
    });
  }

  // Strictly sort by parsed timestamp instant; never trust input array order.
  includedRaw.sort((a, b) => a.timestampMs - b.timestampMs);

  const seenIds = new Map<string, number>();
  const events: RegistryEntry[] = [];
  const openRequiredEventIds: string[] = [];

  for (const item of includedRaw) {
    const originalId = item.event.id;
    const count = (seenIds.get(originalId) ?? 0) + 1;
    seenIds.set(originalId, count);

    let registryId = originalId;
    if (count > 1) {
      registryId = `${originalId}__dup${count}`;
      warnings.push(
        `Duplicate event ID "${originalId}" detected in input; assigned "${registryId}" to preserve both records verbatim.`,
      );
    }

    const entry: RegistryEntry = {
      id: registryId,
      originalId,
      kind: 'event',
      bucket: item.bucket,
      text: item.event.description,
      timestamp: item.event.timestamp,
      timestampMs: item.timestampMs,
      type: item.event.type,
      room: item.event.room ?? null,
      guest: item.event.guest ?? null,
      status: item.event.status,
    };

    events.push(entry);
    byId.set(entry.id, entry);

    const normalizedStatus = item.event.status.trim().toLowerCase();
    if (normalizedStatus === 'unresolved' || normalizedStatus === 'pending') {
      openRequiredEventIds.push(entry.id);
    }
  }

  const referenceYear = Number(request.morningDate.slice(0, 4));
  const proseResult = parseProseEntries(
    request.proseText,
    request.morningDate,
    referenceYear,
  );
  warnings.push(...proseResult.warnings);

  for (const proseEntry of proseResult.entries) {
    byId.set(proseEntry.id, proseEntry);
  }

  return {
    byId,
    events,
    prose: proseResult.entries,
    excludedFutureIds,
    excludedFutureProseCount: proseResult.excludedFutureProseCount,
    openRequiredEventIds,
    warnings,
  };
}
