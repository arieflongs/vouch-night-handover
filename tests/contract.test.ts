import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, MAX_BODY_BYTES } from '../src/app';
import { createGeminiGenerator, type LlmGenerator } from '../src/gemini';
import { buildSourceRegistry } from '../src/registry';
import { classifyTimestamp, shiftWindowForMorning } from '../src/time';
import type { HandoverRequest } from '../src/types';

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

const ORIGINAL_KEY = process.env.GEMINI_API_KEY;
afterEach(() => {
  if (ORIGINAL_KEY === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = ORIGINAL_KEY;
  }
});

function makeFixtureRequest(morningDate: string, proseText = proseFixture): HandoverRequest {
  return {
    hotel: eventsFixture.hotel,
    events: eventsFixture.events,
    proseText,
    morningDate,
  };
}

function makeGeminiOkResponse(items: unknown[], warnings: string[] = []): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify({ items, warnings }) }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('exact 07:00:00 vs 07:00:01 shift cutoff boundaries', () => {
  it('handles exact second boundaries for +08:00 and UTC instant equivalence', () => {
    const win = shiftWindowForMorning('2026-05-29', '+08:00');
    expect(classifyTimestamp(Date.parse('2026-05-28T07:00:00+08:00'), win)).toBe('prior');
    expect(classifyTimestamp(Date.parse('2026-05-28T07:00:01+08:00'), win)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T07:00:00+08:00'), win)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T07:00:01+08:00'), win)).toBe('future');

    // Cross-timezone UTC equivalence: 2026-05-28T23:00:00Z === 2026-05-29T07:00:00+08:00
    expect(classifyTimestamp(Date.parse('2026-05-28T23:00:00Z'), win)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-28T23:00:01Z'), win)).toBe('future');
  });

  it('handles negative offset (-05:00) and IANA DST zone (America/New_York)', () => {
    const fixedWin = shiftWindowForMorning('2026-05-29', '-05:00');
    expect(fixedWin.shiftCutoffIso).toBe('2026-05-29T07:00:00-05:00');
    expect(classifyTimestamp(Date.parse('2026-05-29T12:00:00Z'), fixedWin)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T12:00:01Z'), fixedWin)).toBe('future');

    // Summer EDT is UTC-4
    const nyWin = shiftWindowForMorning('2026-05-29', 'America/New_York');
    expect(nyWin.shiftCutoffIso).toBe('2026-05-29T07:00:00-04:00');
    expect(classifyTimestamp(Date.parse('2026-05-29T11:00:00Z'), nyWin)).toBe('tonight');
    expect(classifyTimestamp(Date.parse('2026-05-29T11:00:01Z'), nyWin)).toBe('future');
  });
});

describe('strict 4xx validation & abuse guard matrix', () => {
  const app = createApp();

  it('rejects malformed JSON and non-object JSON roots with 400', async () => {
    const malformed = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"hotel":',
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as { code: string }).code).toBe('MALFORMED_JSON');

    for (const root of ['[]', '"str"', 'null']) {
      const res = await app.request('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: root,
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
    }
  });

  it('rejects invalid dates, timezones, timestamps, and bad field types with 400', async () => {
    const baseHotel = { id: 'h1', name: 'Test Hotel', timezone: '+08:00' };
    const invalidBodies: unknown[] = [
      { hotel: baseHotel, events: [], proseText: '', morningDate: '2026-02-30' },
      { hotel: baseHotel, events: [], proseText: '', morningDate: '2026-13-01' },
      { hotel: baseHotel, events: [], proseText: '', morningDate: '2026/05/30' },
      { hotel: { ...baseHotel, timezone: '+15:00' }, events: [], proseText: '', morningDate: '2026-05-30' },
      { hotel: { ...baseHotel, timezone: 'Invalid/Zone' }, events: [], proseText: '', morningDate: '2026-05-30' },
      { hotel: { ...baseHotel, rooms: -1 }, events: [], proseText: '', morningDate: '2026-05-30' },
      { hotel: baseHotel, events: 'nope', proseText: '', morningDate: '2026-05-30' },
      { hotel: baseHotel, events: [], proseText: 123, morningDate: '2026-05-30' },
      {
        hotel: baseHotel,
        events: [{ id: 'e1', timestamp: '2026-05-29T01:00:00', type: 'note', description: 'no tz', status: 'resolved' }],
        proseText: '',
        morningDate: '2026-05-30',
      },
      {
        hotel: baseHotel,
        events: [{ id: 'e1', timestamp: '2026-02-30T01:00:00+08:00', type: 'note', description: 'bad date', status: 'resolved' }],
        proseText: '',
        morningDate: '2026-05-30',
      },
      {
        hotel: baseHotel,
        events: [{ id: 'e1', timestamp: 'not-iso', type: 'note', description: 99, status: 'resolved' }],
        proseText: '',
        morningDate: '2026-05-30',
      },
    ];

    for (const payload of invalidBodies) {
      const res = await app.request('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
    }
  });

  it('blocks oversized bodies with HTTP 413 (with or without Content-Length) and >500 events with 400', async () => {
    const tooLargeWithHeader = await app.request('/handover', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(MAX_BODY_BYTES + 10),
      },
      body: '{}',
    });
    expect(tooLargeWithHeader.status).toBe(413);
    expect(((await tooLargeWithHeader.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');

    const hugeProse = 'a'.repeat(MAX_BODY_BYTES + 50);
    const tooLargeBody = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'h1', name: 'Test', timezone: '+08:00' },
        events: [],
        proseText: hugeProse,
        morningDate: '2026-05-30',
      }),
    });
    expect(tooLargeBody.status).toBe(413);
    expect(((await tooLargeBody.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');

    const tooManyEvents = Array.from({ length: 501 }, (_, idx) => ({
      id: `evt_${idx}`,
      timestamp: '2026-05-29T01:00:00+08:00',
      type: 'note',
      description: 'x',
      status: 'resolved',
    }));
    const res501 = await app.request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: { id: 'h1', name: 'Test', timezone: '+08:00' },
        events: tooManyEvents,
        proseText: '',
        morningDate: '2026-05-30',
      }),
    });
    expect(res501.status).toBe(400);
    expect(((await res501.json()) as { code: string }).code).toBe('VALIDATION_ERROR');
  });
});

describe('Gemini retry, upstream errors, timeouts, and missing key (never fake 200)', () => {
  const sampleReq = makeFixtureRequest('2026-05-29', '');

  it('falls back across GEMINI_FALLBACK_MODELS on 503/429 and records active model', async () => {
    const calledUrls: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
      calledUrls.push(String(input));
      if (calledUrls.length === 1) {
        return new Response('temporary high demand', { status: 503 });
      }
      if (calledUrls.length === 2) {
        return new Response('rate limit exceeded', { status: 429 });
      }
      return makeGeminiOkResponse([
        { text: 'Room 112 aircon OOO.', priority: 'act', state: 'still_open', refs: ['evt_0002'] },
      ]);
    };

    const gen = createGeminiGenerator({
      apiKey: 'test-key',
      model: 'gemini-3.5-flash-lite',
      fallbackModels: ['gemini-3.1-flash-lite', 'gemini-3.8-flash'],
      retryDelayMs: 1,
      fetchFn,
    });
    const req = {
      hotel: eventsFixture.hotel,
      events: [eventsFixture.events[1]],
      proseText: '',
      morningDate: '2026-05-29',
    };
    const win = shiftWindowForMorning('2026-05-29', req.hotel.timezone);
    const registry = buildSourceRegistry(req, win);
    const result = await gen.generate({ request: req, registry, window: win, requestId: 'req-fb' });

    expect(calledUrls).toHaveLength(3);
    expect(calledUrls[0]).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(calledUrls[1]).toContain('/models/gemini-3.1-flash-lite:generateContent');
    expect(calledUrls[2]).toContain('/models/gemini-3.8-flash:generateContent');
    expect(result.model).toBe('gemini-3.8-flash');
  });

  it('retries once on transient 503 when no fallback models are configured', async () => {
    let calls = 0;
    const fetchFn: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('temporary high demand', { status: 503 });
      }
      return makeGeminiOkResponse([
        { text: 'Room 112 aircon OOO.', priority: 'act', state: 'still_open', refs: ['evt_0002'] },
      ]);
    };

    const gen = createGeminiGenerator({
      apiKey: 'test-key',
      fallbackModels: [],
      retryDelayMs: 1,
      fetchFn,
    });
    const res = await createApp({ generator: gen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: eventsFixture.hotel,
        events: [eventsFixture.events[1]],
        proseText: '',
        morningDate: '2026-05-29',
      }),
    });

    expect(calls).toBe(2);
    expect(res.status).toBe(200);
  });

  it('returns sanitized 502 on persistent 429 or 503 without leaking raw upstream JSON', async () => {
    for (const upstreamStatus of [429, 503]) {
      let calls = 0;
      const fetchFn: typeof fetch = async () => {
        calls += 1;
        return new Response('{"error":{"message":"RAW_SECRET_UPSTREAM_DETAIL"}}', {
          status: upstreamStatus,
        });
      };
      const gen = createGeminiGenerator({
        apiKey: 'test-key',
        model: 'gemini-3.5-flash-lite',
        fallbackModels: ['gemini-3.1-flash-lite', 'gemini-3.8-flash'],
        retryDelayMs: 1,
        fetchFn,
      });
      const res = await createApp({ generator: gen }).request('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sampleReq),
      });
      expect(calls).toBe(3);
      expect(res.status).toBe(502);
      const body = (await res.json()) as { code: string; error: string };
      expect(body.code).toBe('LLM_UPSTREAM_ERROR');
      expect(body.error).not.toContain('RAW_SECRET_UPSTREAM_DETAIL');
      expect(body.error).toContain('temporarily unavailable');
    }
  });

  it('does not retry non-transient 400/404 upstream errors', async () => {
    for (const upstreamStatus of [400, 404]) {
      let calls = 0;
      const fetchFn: typeof fetch = async () => {
        calls += 1;
        return new Response('bad model', { status: upstreamStatus });
      };
      const gen = createGeminiGenerator({ apiKey: 'test-key', retryDelayMs: 1, fetchFn });
      const res = await createApp({ generator: gen }).request('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sampleReq),
      });
      expect(calls).toBe(1);
      expect(res.status).toBe(502);
    }
  });

  it('returns 504 on abort/timeout and 502 on malformed JSON or invalid schema output', async () => {
    const abortFetch: typeof fetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const resTimeout = await createApp({
      generator: createGeminiGenerator({ apiKey: 'test-key', timeoutMs: 50, fetchFn: abortFetch }),
    }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleReq),
    });
    expect(resTimeout.status).toBe(504);
    expect(((await resTimeout.json()) as { code: string }).code).toBe('LLM_TIMEOUT');

    const badJsonFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '{not-json' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const resBadJson = await createApp({
      generator: createGeminiGenerator({ apiKey: 'test-key', fetchFn: badJsonFetch }),
    }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleReq),
    });
    expect(resBadJson.status).toBe(502);
    expect(((await resBadJson.json()) as { code: string }).code).toBe('LLM_INVALID_OUTPUT');

    const badSchemaFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: JSON.stringify({ items: [{ text: 'missing refs' }], warnings: [] }) }] } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const resBadSchema = await createApp({
      generator: createGeminiGenerator({ apiKey: 'test-key', fetchFn: badSchemaFetch }),
    }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleReq),
    });
    expect(resBadSchema.status).toBe(502);
    expect(((await resBadSchema.json()) as { code: string }).code).toBe('LLM_INVALID_OUTPUT');
  });

  it('returns 503 when GEMINI_API_KEY is missing for non-empty feed', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await createApp().request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleReq),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe('MISSING_API_KEY');
  });
});

describe('prompt injection & grounding failure sentinels via HTTP', () => {
  it('returns 502 when compromised LLM collapses to empty items on 30 May', async () => {
    const hijackedGen: LlmGenerator = {
      async generate() {
        return {
          model: 'mock-hijacked',
          rawTextLength: 30,
          output: { items: [], warnings: ['All clear'] },
        };
      },
    };
    const res = await createApp({ generator: hijackedGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeFixtureRequest('2026-05-30')),
    });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { code: string }).code).toBe('GROUNDING_VERIFICATION_FAILED');
  });

  it('returns 502 when LLM leaks future evt_0014 on 29 May or cites hallucinated ID', async () => {
    const leakGen: LlmGenerator = {
      async generate() {
        return {
          model: 'mock-leak',
          rawTextLength: 40,
          output: {
            items: [
              { text: 'Leaked event.', priority: 'act', state: 'new_tonight', refs: ['evt_0014'] },
            ],
            warnings: [],
          },
        };
      },
    };
    const resLeak = await createApp({ generator: leakGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeFixtureRequest('2026-05-29')),
    });
    expect(resLeak.status).toBe(502);
    expect(((await resLeak.json()) as { code: string }).code).toBe('GROUNDING_VERIFICATION_FAILED');

    const hallucinateGen: LlmGenerator = {
      async generate() {
        return {
          model: 'mock-hallucinate',
          rawTextLength: 40,
          output: {
            items: [
              { text: 'Fake incident.', priority: 'act', state: 'new_tonight', refs: ['evt_fake_999'] },
            ],
            warnings: [],
          },
        };
      },
    };
    const resFake = await createApp({ generator: hallucinateGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeFixtureRequest('2026-05-29')),
    });
    expect(resFake.status).toBe(502);
    expect(((await resFake.json()) as { code: string }).code).toBe('GROUNDING_VERIFICATION_FAILED');
  });

  it('auto-recovers omitted evt_0017 with warning when LLM returns another valid item', async () => {
    const partialGen: LlmGenerator = {
      async generate() {
        return {
          model: 'mock-partial',
          rawTextLength: 40,
          output: {
            items: [
              { text: 'Room 112 aircon OOO.', priority: 'act', state: 'still_open', refs: ['evt_0002'] },
            ],
            warnings: [],
          },
        };
      },
    };
    const res = await createApp({ generator: partialGen }).request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeFixtureRequest('2026-05-29')),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ refs: string[]; flags?: string[] }>;
      warnings: string[];
    };
    const recovered17 = body.items.find((i) => i.refs.includes('evt_0017'));
    expect(recovered17?.flags).toContain('auto_recovered_coverage');
    expect(body.warnings.some((w) => w.includes('evt_0017'))).toBe(true);
  });
});

describe('edge cases & security headers across routes', () => {
  it('warns explicitly when all events are after shift cutoff (never silent all-clear)', async () => {
    const res = await createApp().request('/handover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hotel: eventsFixture.hotel,
        events: [eventsFixture.events[0]], // 2026-05-25T23:14:00+08:00
        proseText: '',
        morningDate: '2026-05-20',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; warnings: string[] };
    expect(body.items).toEqual([]);
    expect(body.warnings[0]).toContain('on or before the shift cutoff');
  });

  it('preserves duplicate event IDs verbatim with disambiguated IDs and warning', () => {
    const req: HandoverRequest = {
      hotel: eventsFixture.hotel,
      events: [
        {
          id: 'evt_dup',
          timestamp: '2026-05-29T01:00:00+08:00',
          type: 'note',
          description: 'First version',
          status: 'pending',
        },
        {
          id: 'evt_dup',
          timestamp: '2026-05-29T02:00:00+08:00',
          type: 'note',
          description: 'Second version',
          status: 'pending',
        },
      ],
      proseText: '',
      morningDate: '2026-05-29',
    };
    const registry = buildSourceRegistry(req, shiftWindowForMorning('2026-05-29', '+08:00'));
    expect(registry.events).toHaveLength(2);
    expect(registry.byId.get('evt_dup')?.text).toBe('First version');
    expect(registry.byId.get('evt_dup__dup2')?.text).toBe('Second version');
    expect(registry.warnings.some((w) => w.includes('Duplicate event ID'))).toBe(true);
  });

  it('attaches security headers to /, /app.js, and POST /handover responses', async () => {
    const app = createApp();
    const routes = [
      app.request('/'),
      app.request('/app.js'),
      app.request('/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hotel: { id: 'lumen-sg', name: 'Lumen', timezone: '+08:00' },
          events: [],
          proseText: '',
          morningDate: '2026-05-30',
        }),
      }),
    ];
    for (const res of await Promise.all(routes)) {
      expect(res.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
      expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    }
  });

  it('ships operator-clean Browser View copy, Retry fix, and XSS deduplication', async () => {
    const app = createApp();
    const html = await (await app.request('/')).text();
    const js = await (await app.request('/app.js')).text();

    expect(html).not.toContain('(anti-XSS DOM rendering)');
    const detailsStart = html.indexOf('<details id="payloadDetails">');
    const detailsEnd = html.indexOf('</details>', detailsStart);
    const xssBtnPos = html.indexOf('id="btnXssTest"');
    expect(detailsStart).toBeGreaterThan(-1);
    expect(xssBtnPos).toBeGreaterThan(detailsStart);
    expect(xssBtnPos).toBeLessThan(detailsEnd);

    expect(js).toContain('inputsDirty');
    expect(js).toContain('body.details');
    expect(js).toContain('Empty feed loaded (0 events, no prose log).');
    expect(js).toContain('evt_xss_test');
    expect(js).toContain('alreadyExists');
  });
});
