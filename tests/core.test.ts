import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createGeminiGenerator, buildPromptPayload, type LlmGenerator } from '../src/gemini';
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

describe('pre-Fase-4 grounding & gemini normalization fixes', () => {
  it('normalizes models/ prefix and sends maxOutputTokens without temperature for Gemini 3.5+', async () => {
    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;
    const fakeFetch: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          text: 'Room 112 aircon remains OOO.',
                          priority: 'act',
                          state: 'still_open',
                          refs: ['evt_0002'],
                        },
                      ],
                      warnings: [],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const req = makeFixtureRequest('2026-05-29');
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);
    const gen = createGeminiGenerator({
      apiKey: 'test-key-not-real',
      model: 'models/gemini-3.5-flash-lite',
      fetchFn: fakeFetch,
    });
    const res = await gen.generate({ request: req, registry, window: win, requestId: 'req-norm' });

    expect(capturedUrl).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(capturedUrl).not.toContain('/models/models/');
    expect(res.model).toBe('gemini-3.5-flash-lite');
    const genCfg = (capturedBody as { generationConfig?: Record<string, unknown> } | null)?.generationConfig;
    expect(genCfg?.maxOutputTokens).toBe(4096);
    expect(genCfg?.temperature).toBeUndefined();
  });

  it('enforces deterministic temporal state guard when all cited refs are prior', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const output: LlmOutput = {
      items: [
        {
          text: 'Corridor leak resolved on 29 May.',
          priority: 'fyi',
          state: 'newly_resolved',
          refs: ['evt_0008', 'prose_005', 'evt_0013'],
        },
        {
          text: 'Room 220 early checkout still pending.',
          priority: 'pending',
          state: 'new_tonight',
          refs: ['evt_0017'],
        },
      ],
      warnings: [],
    };

    const result = verifyAndHydrate(output, registry, req, win, { requestId: 'req-guard' });
    const leak = result.items.find((i) => i.refs.includes('evt_0013'));
    const r220 = result.items.find((i) => i.refs.includes('evt_0017'));
    expect(leak?.state).toBe('resolved_earlier');
    expect(r220?.state).toBe('still_open');
  });

  it('does not falsely reopen evt_0008 as pending/still_open when evt_0013 resolved it', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const output: LlmOutput = {
      items: [
        {
          text: 'Room 112 aircon scheduled.',
          priority: 'pending',
          state: 'still_open',
          refs: ['evt_0002', 'evt_0018', 'prose_004'],
        },
      ],
      warnings: [],
    };

    const result = verifyAndHydrate(output, registry, req, win, { requestId: 'req-leak-verify' });
    const leakItem = result.items.find((i) => i.refs.includes('evt_0008'));
    expect(leakItem).toBeDefined();
    expect(leakItem?.priority).toBe('fyi');
    expect(leakItem?.state).toBe('resolved_earlier');
    expect(leakItem?.refs).toContain('evt_0013');
    expect(leakItem?.flags).toContain('auto_recovered_verify_resolution');
    expect(result.warnings.some((w) => w.includes('evt_0008→evt_0013'))).toBe(true);
  });

  it('deterministically flags post-midnight relative "tomorrow" dates as ambiguous_date', () => {
    const req = makeFixtureRequest('2026-05-30');
    const win = shiftWindowForMorning('2026-05-30', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);

    const output: LlmOutput = {
      items: [
        {
          text: 'Room 309 deposit uncollected; guest checking out.',
          priority: 'act',
          state: 'still_open',
          refs: ['evt_0006', 'evt_0007', 'evt_0014', 'prose_008'],
        },
      ],
      warnings: [],
    };

    const result = verifyAndHydrate(output, registry, req, win, { requestId: 'req-ambig' });
    const r309 = result.items.find((i) => i.refs.includes('evt_0014'));
    expect(r309?.flags).toContain('ambiguous_date');
    expect(result.warnings.some((w) => w.includes('2026-05-30') && w.includes('2026-05-31'))).toBe(true);
  });
});

describe('Browser View Anti-XSS & security headers (Fase 4)', () => {
  it('serves GET / with CSP security headers and no inline scripts', async () => {
    const app = createApp();
    const res = await app.request('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');

    const html = await res.text();
    expect(html).toContain('<script src="/app.js" defer></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  });

  it('serves GET /app.js with zero unsafe DOM sinks', async () => {
    const app = createApp();
    const res = await app.request('/app.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/javascript');
    const js = await res.text();
    expect(js).not.toMatch(/\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\s*\(|new\s+Function)\b/);
    expect(js).toContain('textContent');
  });

  it('defines matching security headers in public/_headers', () => {
    const headersFile = readFileSync(resolve(process.cwd(), 'public/_headers'), 'utf8');
    expect(headersFile).toContain('Content-Security-Policy:');
    expect(headersFile).toContain('X-Content-Type-Options: nosniff');
    expect(headersFile).toContain('X-Frame-Options: DENY');
  });

  it('preserves raw HTML XSS payloads verbatim in sources without corrupting evidence', async () => {
    const xssPayload = '<img src=x onerror="alert(1)"><script>alert("xss")</script><b>bold</b>';
    const mockGen: LlmGenerator = {
      async generate() {
        return {
          model: 'mock-gemini',
          rawTextLength: 10,
          output: {
            items: [
              {
                text: 'Untrusted HTML note logged.',
                priority: 'pending',
                state: 'new_tonight',
                refs: ['evt_xss'],
              },
            ],
            warnings: [],
          },
        };
      },
    };

    const res = await createApp({ generator: mockGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: eventsFixture.hotel,
        events: [
          {
            id: 'evt_xss',
            timestamp: '2026-05-30T02:00:00+08:00',
            type: 'guest_message',
            room: '101',
            guest: 'Probe',
            description: xssPayload,
            status: 'pending',
          },
        ],
        proseText: '',
        morningDate: '2026-05-30',
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { sources: Record<string, { text: string }> };
    expect(body.sources.evt_xss.text).toBe(xssPayload);
  });
});
