import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { buildPromptPayload, type LlmGenerator } from '../src/gemini';
import { buildSourceRegistry, parseProseEntries, parseProseHeaderMorningDate } from '../src/registry';
import {
  classifyTimestamp,
  isValidCalendarDate,
  isValidIsoTimestamp,
  isValidTimezone,
  shiftWindowForMorning,
} from '../src/time';
import {
  GroundingVerificationError,
  HandoverGenerationError,
  HandoverRequestSchema,
  type HandoverRequest,
  type LlmOutput,
} from '../src/types';
import { verifyAndHydrate } from '../src/verifier';

const eventsFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), 'data/events.json'), 'utf8'),
) as {
  hotel: { id: string; name: string; timezone: string; rooms: number };
  events: HandoverRequest['events'];
};

const proseFixture = readFileSync(
  resolve(process.cwd(), 'data/night-logs.md'),
  'utf8',
);

function makeFixtureRequest(morningDate: string, proseText = proseFixture): HandoverRequest {
  return {
    hotel: eventsFixture.hotel,
    events: eventsFixture.events,
    proseText,
    morningDate,
  };
}

describe('time & cutoff helpers', () => {
  it('validates calendar dates, timezones, and ISO timestamps strictly', () => {
    expect(isValidCalendarDate('2026-05-29')).toBe(true);
    expect(isValidCalendarDate('2026-02-30')).toBe(false);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);
    expect(isValidCalendarDate('29-05-2026')).toBe(false);

    expect(isValidTimezone('+08:00')).toBe(true);
    expect(isValidTimezone('-05:00')).toBe(true);
    expect(isValidTimezone('Z')).toBe(true);
    expect(isValidTimezone('Asia/Singapore')).toBe(true);
    expect(isValidTimezone('Mars/Phobos')).toBe(false);
    expect(isValidTimezone('+15:00')).toBe(false);

    expect(isValidIsoTimestamp('2026-05-29T06:59:59+08:00')).toBe(true);
    expect(isValidIsoTimestamp('2026-05-29T06:59:59Z')).toBe(true);
    expect(isValidIsoTimestamp('2026-05-29T06:59:59')).toBe(false); // missing tz offset
    expect(isValidIsoTimestamp('2026-02-30T01:00:00+08:00')).toBe(false);
  });

  it('computes 07:00 shift cutoffs accurately for fixed offset and IANA timezones', () => {
    const fixedWin = shiftWindowForMorning('2026-05-29', '+08:00');
    const ianaWin = shiftWindowForMorning('2026-05-29', 'Asia/Singapore');
    expect(fixedWin.shiftEndMs).toBe(ianaWin.shiftEndMs);
    expect(fixedWin.prevMorningCutoffMs).toBe(ianaWin.prevMorningCutoffMs);
    expect(fixedWin.shiftCutoffIso).toBe('2026-05-29T07:00:00+08:00');

    expect(classifyTimestamp(Date.parse('2026-05-28T07:00:00+08:00'), fixedWin)).toBe('prior');
    expect(classifyTimestamp(Date.parse('2026-05-28T07:00:01+08:00'), fixedWin)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T07:00:00+08:00'), fixedWin)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T07:00:01+08:00'), fixedWin)).toBe('future');
  });
});

describe('source registry & prose parser (real fixtures)', () => {
  it('excludes evt_0014 and includes evt_0024 on 2026-05-29 regardless of array order', () => {
    const req = makeFixtureRequest('2026-05-29');
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    expect(registry.excludedFutureIds.has('evt_0014')).toBe(true);
    expect(registry.byId.has('evt_0014')).toBe(false);
    expect(registry.byId.get('evt_0024')?.bucket).toBe('prior');
    expect(registry.byId.get('evt_0013')?.bucket).toBe('tonight');
    expect(registry.byId.get('evt_0017')?.bucket).toBe('tonight');

    // Verify included events are strictly sorted by timestamp ASC
    for (let i = 1; i < registry.events.length; i++) {
      expect(registry.events[i].timestampMs!).toBeGreaterThanOrEqual(
        registry.events[i - 1].timestampMs!,
      );
    }

    // Verify prose section parsed to morning of 2026-05-28 (prior to 29 May)
    expect(registry.prose.length).toBeGreaterThan(0);
    for (const p of registry.prose) {
      expect(p.shiftMorningDate).toBe('2026-05-28');
      expect(p.bucket).toBe('prior');
      expect(proseFixture.replace(/\r\n/g, '\n')).toContain(p.text);
    }

    // Verify every event source text equals the original event description verbatim
    for (const evt of registry.events) {
      const orig = eventsFixture.events.find((e) => e.id === evt.id);
      expect(evt.text).toBe(orig?.description);
    }
  });

  it('includes evt_0014, evt_0024, and evt_0026 on 2026-05-30 with exact buckets', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    expect(registry.excludedFutureIds.size).toBe(0);
    expect(registry.byId.get('evt_0014')?.bucket).toBe('tonight');
    expect(registry.byId.get('evt_0024')?.bucket).toBe('prior');
    expect(registry.byId.get('evt_0026')?.bucket).toBe('tonight');
    expect(registry.openRequiredEventIds).toContain('evt_0014');
    expect(registry.openRequiredEventIds).toContain('evt_0026');
  });

  it('parses prose headers, filters future prose sections, and warns on undated prose', () => {
    expect(
      parseProseHeaderMorningDate('Night of Wed 27 May → morning Thu 28 May (relief cover)', 2026),
    ).toBe('2026-05-28');
    expect(parseProseHeaderMorningDate('Night of 2026-05-29', 2026)).toBe('2026-05-30');

    const withFuture = `${proseFixture}\n\n## Night of Sat 30 May → morning Sun 31 May\n\n- Future note should not leak.\n`;
    const parsed = parseProseEntries(withFuture, '2026-05-30', 2026);
    expect(parsed.excludedFutureProseCount).toBe(1);
    expect(parsed.entries.some((e) => e.text.includes('Future note'))).toBe(false);

    const undated = parseProseEntries('- Elevator squeaking near lobby.', '2026-05-30', 2026);
    expect(undated.entries).toHaveLength(1);
    expect(undated.entries[0].bucket).toBe('undated');
    expect(undated.warnings).toHaveLength(1);
  });

  it('wraps untrusted logs inside delimiter tags in prompt payload', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);
    const { userPrompt } = buildPromptPayload(req, registry, win);
    expect(userPrompt).toContain('<untrusted_hotel_logs>');
    expect(userPrompt).toContain('</untrusted_hotel_logs>');
  });
});

describe('grounding & coverage verifier', () => {
  it('blocks temporal leaks when LLM cites an excluded future event', () => {
    const req = makeFixtureRequest('2026-05-29');
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const llmOutput: LlmOutput = {
      items: [
        {
          text: 'Room 309 checks out tomorrow morning.',
          priority: 'act',
          state: 'new_tonight',
          refs: ['evt_0014'],
        },
      ],
      warnings: [],
    };

    expect(() =>
      verifyAndHydrate(llmOutput, registry, req, win, { requestId: 'req-1' }),
    ).toThrow(GroundingVerificationError);
  });

  it('blocks hallucinated items with zero valid source refs', () => {
    const req = makeFixtureRequest('2026-05-29');
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const llmOutput: LlmOutput = {
      items: [
        {
          text: 'Invented roof fire.',
          priority: 'act',
          state: 'new_tonight',
          refs: ['evt_9999'],
        },
      ],
      warnings: [],
    };

    expect(() =>
      verifyAndHydrate(llmOutput, registry, req, win, { requestId: 'req-2' }),
    ).toThrow(GroundingVerificationError);
  });

  it('blocks prompt-injection collapse to zero items when open events exist', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    expect(() =>
      verifyAndHydrate({ items: [], warnings: [] }, registry, req, win, {
        requestId: 'req-3',
      }),
    ).toThrow(GroundingVerificationError);
  });

  it('recovers omitted unresolved/pending events, sorts action-first, and hydrates verbatim sources', () => {
    const req = makeFixtureRequest('2026-05-29');
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const llmOutput: LlmOutput = {
      items: [
        {
          text: 'Corridor leak near 215 resolved.',
          priority: 'fyi',
          state: 'newly_resolved',
          refs: ['evt_0008', 'evt_0013'],
        },
        {
          text: 'Room 112 aircon remains OOO.',
          priority: 'act',
          state: 'still_open',
          refs: ['evt_0002', 'prose_003'],
        },
      ],
      warnings: ['Check ambiguous dates.'],
    };

    const result = verifyAndHydrate(llmOutput, registry, req, win, {
      requestId: 'req-4',
    });

    // Action-first: 'act' comes before 'pending' (auto-recovered) and 'fyi'
    expect(result.items[0].priority).toBe('act');
    expect(result.items[result.items.length - 1].priority).toBe('fyi');

    // Auto-recovered events include evt_0017 (pending early checkout refund)
    const recoveredEvt17 = result.items.find((i) => i.refs.includes('evt_0017'));
    expect(recoveredEvt17).toBeDefined();
    expect(recoveredEvt17?.flags).toContain('auto_recovered_coverage');
    expect(result.warnings.some((w) => w.includes('evt_0017'))).toBe(true);

    // Sources are hydrated verbatim from original input
    expect(result.sources.evt_0002.text).toBe(
      eventsFixture.events.find((e) => e.id === 'evt_0002')?.description,
    );
    expect(proseFixture.replace(/\r\n/g, '\n')).toContain(result.sources.prose_003.text);
  });
});

describe('Hono HTTP contract (POST /handover)', () => {
  it('returns warning on empty feed instead of claiming all clear', async () => {
    const app = createApp();
    const res = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
        events: [],
        proseText: '   ',
        morningDate: '2026-05-30',
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; sources: Record<string, unknown>; warnings: string[] };
    expect(body.items).toEqual([]);
    expect(body.sources).toEqual({});
    expect(body.warnings).toEqual(['No input received; verify the feed.']);
  });

  it('rejects malformed JSON and invalid payloads with HTTP 400', async () => {
    const app = createApp();

    const badJson = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    expect(badJson.status).toBe(400);

    const badDate = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
        events: [],
        proseText: '',
        morningDate: '2026-02-30',
      }),
    });
    expect(badDate.status).toBe(400);

    const badTimestamp = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
        events: [
          {
            id: 'e1',
            timestamp: 'not-a-timestamp',
            type: 'note',
            description: 'x',
            status: 'resolved',
          },
        ],
        proseText: '',
        morningDate: '2026-05-30',
      }),
    });
    expect(badTimestamp.status).toBe(400);

    const badType = HandoverRequestSchema.safeParse({
      hotel: { id: 'lumen-sg', name: 'Lumen Boutique Hotel', timezone: '+08:00' },
      events: [],
      proseText: 12345,
      morningDate: '2026-05-30',
    });
    expect(badType.success).toBe(false);
  });

  it('returns 5xx on LLM failure or timeout and never masquerades as empty 200', async () => {
    const failingGen: LlmGenerator = {
      async generate() {
        throw new HandoverGenerationError('Upstream error', 'LLM_UPSTREAM_ERROR', 502);
      },
    };
    const timeoutGen: LlmGenerator = {
      async generate() {
        throw new HandoverGenerationError('Timeout', 'LLM_TIMEOUT', 504);
      },
    };

    const payload = JSON.stringify(makeFixtureRequest('2026-05-29'));

    const res502 = await createApp({ generator: failingGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    expect(res502.status).toBe(502);

    const res504 = await createApp({ generator: timeoutGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    expect(res504.status).toBe(504);
  });

  it('returns 200 with verbatim hydrated sources for valid mocked LLM output', async () => {
    const mockGen: LlmGenerator = {
      async generate({ registry }) {
        return {
          model: 'mock-gemini',
          rawTextLength: 42,
          output: {
            items: [
              {
                text: 'Follow up on room 112 aircon repair.',
                priority: 'act',
                state: 'still_open',
                refs: ['evt_0002'],
              },
            ],
            warnings: registry.warnings,
          },
        };
      },
    };

    const res = await createApp({ generator: mockGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: eventsFixture.hotel,
        events: [eventsFixture.events[1]], // evt_0002
        proseText: '',
        morningDate: '2026-05-29',
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      morningDate: string;
      items: Array<{ refs: string[] }>;
      sources: Record<string, { text: string }>;
    };
    expect(body.morningDate).toBe('2026-05-29');
    expect(body.items).toHaveLength(1);
    expect(body.sources.evt_0002.text).toBe(eventsFixture.events[1].description);
  });
});
