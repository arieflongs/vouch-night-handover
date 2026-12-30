const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FIXED_OFFSET_RE = /^(Z|([+-])(\d{2}):(\d{2}))$/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export interface ShiftWindow {
  morningDate: string;
  timezone: string;
  shiftEndMs: number;
  prevMorningCutoffMs: number;
  shiftCutoffIso: string;
}

export type TimeBucket = 'prior' | 'tonight' | 'future';

export function isValidCalendarDate(dateStr: string): boolean {
  const match = DATE_ONLY_RE.exec(dateStr);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export function parseFixedOffsetMinutes(tz: string): number | null {
  const match = FIXED_OFFSET_RE.exec(tz);
  if (!match) return null;
  if (match[1] === 'Z') return 0;

  const sign = match[2] === '+' ? 1 : -1;
  const hours = Number(match[3]);
  const minutes = Number(match[4]);
  if (hours > 14 || minutes > 59) return null;
  if (hours === 14 && minutes > 0) return null;
  return sign * (hours * 60 + minutes);
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  if (FIXED_OFFSET_RE.test(tz)) {
    return parseFixedOffsetMinutes(tz) !== null;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
    return true;
  } catch {
    return false;
  }
}

export function isValidIsoTimestamp(ts: string): boolean {
  if (typeof ts !== 'string') return false;
  const match = ISO_TIMESTAMP_RE.exec(ts);
  if (!match) return false;

  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  if (!isValidCalendarDate(datePart)) return false;

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;

  if (parseFixedOffsetMinutes(match[8]) === null) return false;

  const parsed = Date.parse(ts);
  return Number.isFinite(parsed);
}

export function addDaysToDate(dateStr: string, deltaDays: number): string {
  const match = DATE_ONLY_RE.exec(dateStr);
  if (!match) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }
  const utc = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays),
  );
  const y = String(utc.getUTCFullYear()).padStart(4, '0');
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getIanaOffsetMinutes(utcMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }

  const asUtcMs = Date.UTC(
    map.year,
    map.month - 1,
    map.day,
    map.hour,
    map.minute,
    map.second,
  );
  return Math.round((asUtcMs - utcMs) / 60000);
}

function formatOffset(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'Z';
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

export function localDateTimeToUtcMs(
  dateStr: string,
  hour: number,
  minute: number,
  second: number,
  timezone: string,
): number {
  const match = DATE_ONLY_RE.exec(dateStr);
  if (!match || !isValidCalendarDate(dateStr)) {
    throw new Error(`Invalid calendar date: ${dateStr}`);
  }

  const naiveUtcMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    hour,
    minute,
    second,
  );

  const fixedOffset = parseFixedOffsetMinutes(timezone);
  if (fixedOffset !== null) {
    return naiveUtcMs - fixedOffset * 60000;
  }

  // Iterative offset lookup handles DST transitions accurately for IANA zones.
  const firstGuessOffset = getIanaOffsetMinutes(naiveUtcMs, timezone);
  let candidateMs = naiveUtcMs - firstGuessOffset * 60000;
  const secondOffset = getIanaOffsetMinutes(candidateMs, timezone);
  if (secondOffset !== firstGuessOffset) {
    candidateMs = naiveUtcMs - secondOffset * 60000;
  }
  return candidateMs;
}

export function shiftWindowForMorning(
  morningDate: string,
  timezone: string,
): ShiftWindow {
  const prevMorningDate = addDaysToDate(morningDate, -1);
  const shiftEndMs = localDateTimeToUtcMs(morningDate, 7, 0, 0, timezone);
  const prevMorningCutoffMs = localDateTimeToUtcMs(
    prevMorningDate,
    7,
    0,
    0,
    timezone,
  );

  const fixedOffset = parseFixedOffsetMinutes(timezone);
  const offsetMin =
    fixedOffset !== null ? fixedOffset : getIanaOffsetMinutes(shiftEndMs, timezone);
  const shiftCutoffIso = `${morningDate}T07:00:00${formatOffset(offsetMin)}`;

  return {
    morningDate,
    timezone,
    shiftEndMs,
    prevMorningCutoffMs,
    shiftCutoffIso,
  };
}

export function classifyTimestamp(
  timestampMs: number,
  window: ShiftWindow,
): TimeBucket {
  if (timestampMs > window.shiftEndMs) return 'future';
  if (timestampMs > window.prevMorningCutoffMs) return 'tonight';
  return 'prior';
}
