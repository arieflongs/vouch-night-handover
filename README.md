# Vouch Night-Shift Handover Service

An action-first, grounded morning handover service that reconciles structured JSON front-desk events (`data/events.json`) and free-text multilingual night logs (`data/night-logs.md`) into a verifiable 7am briefing for hotel managers.

Built with **Hono** (single app shared across Cloudflare Workers and Node.js), **Zod**, **Gemini REST API (`gemini-3.5-flash-lite`)**, and a zero-build, strictly **anti-XSS** browser view (`textContent` / pure DOM APIs only, zero `innerHTML`).

## Live URLs (Cloudflare Workers)

- **Browser View:** https://vouch-night-handover.arieflongs.workers.dev/
- **API Endpoint:** `POST https://vouch-night-handover.arieflongs.workers.dev/handover`
- **Health Check:** `GET https://vouch-night-handover.arieflongs.workers.dev/health`

## Sample `curl` Commands

### 1. Health Check
```bash
curl -sS https://vouch-night-handover.arieflongs.workers.dev/health
```

### 2. Minimal Payload (Empty Feed Warning)
Returns HTTP `200` with an explicit warning (`"No input received; verify the feed."`) rather than claiming all clear:
```bash
curl -sS -X POST https://vouch-night-handover.arieflongs.workers.dev/handover \
  -H "Content-Type: application/json" \
  -d '{
    "hotel": { "id": "lumen-sg", "name": "Lumen Boutique Hotel", "timezone": "+08:00" },
    "events": [],
    "proseText": "",
    "morningDate": "2026-05-30"
  }'
```

### 3. Full Sample Dataset (`2026-05-29` or `2026-05-30`)
Sends `data/events.json` and `data/night-logs.md` in a single request:
```bash
node -e '
const fs = require("fs");
const d = JSON.parse(fs.readFileSync("data/events.json", "utf8"));
const p = fs.readFileSync("data/night-logs.md", "utf8");
process.stdout.write(JSON.stringify({
  hotel: d.hotel,
  events: d.events,
  proseText: p,
  morningDate: "2026-05-30"
}));
' | curl -sS -X POST https://vouch-night-handover.arieflongs.workers.dev/handover \
  -H "Content-Type: application/json" \
  --data-binary @-
```
Change `"2026-05-30"` to `"2026-05-29"` to verify temporal cutoff filtering (`evt_0014` and later events excluded, `evt_0024` retained).

## Architecture Overview

4-layer hybrid pipeline on `POST /handover`:
1. **Input Validation & Abuse Guard**: Enforces 512 KiB max body (`413`), `events <= 500`, `proseText <= 200,000` chars, strict Zod validation (`400` on malformed JSON, invalid dates/timestamps/timezones, bad types), and explicit empty-feed warning.
2. **Deterministic Temporal Cutoff & Verbatim Source Registry**: Filters strictly by `07:00:00` on `morningDate` in `hotel.timezone` (never trusts array order) and indexes immutable `evt_*` / `prose_*` source records directly from original input.
3. **Sandboxed Gemini REST Call**: Native `fetch` + `AbortController` timeout (`30s` default), `maxOutputTokens: 4096`, `responseSchema` structured JSON output, untrusted logs wrapped in `<untrusted_hotel_logs>...</untrusted_hotel_logs>`, and automatic fallback across `GEMINI_FALLBACK_MODELS` (`gemini-3.1-flash-lite,gemini-3.8-flash`) on transient `429`/`503` errors. API key passed via `x-goog-api-key` header; `5xx` responses return sanitized operator-friendly messages while full upstream details stay in structured server logs.
4. **Post-LLM Grounding, Temporal & Coverage Verifier**: Blocks temporal leaks, hallucinated refs, and prompt-injection collapse (`502`); hydrates `sources` verbatim from original input; enforces deterministic `allRefsPrior` state corrections; flags post-midnight relative `"tomorrow"`/`"明天"` dates as `ambiguous_date`; recovers omitted unresolved/pending events without falsely reopening resolved threads.

## Local Development & Testing

```bash
pnpm install
pnpm typecheck
pnpm test
```

### Run on Node.js
```bash
cp .dev.vars.example .dev.vars
# Edit .dev.vars and set GEMINI_API_KEY (optional: GEMINI_MODEL, GEMINI_FALLBACK_MODELS)
pnpm dev:node
# Automatically loads .env / .dev.vars and serves http://localhost:8787
```

### Run on Cloudflare Workers (Wrangler)
```bash
cp .dev.vars.example .dev.vars
# Edit .dev.vars and set GEMINI_API_KEY
pnpm dev:worker
```

## Deploy to Cloudflare Workers

```bash
pnpm deploy
pnpm exec wrangler secret put GEMINI_API_KEY
```

Static assets (`public/sample/*` and `public/_headers`) are bundled automatically via `[assets]` in `wrangler.toml`.

## Documentation
- [AGENTS.md](AGENTS.md) — Engineering conventions, invariants, and regression checklist
- [GEMINI.md](GEMINI.md) — Gemini REST API runtime configuration & safety rules
- [DECISIONS.md](DECISIONS.md) — Architecture tradeoffs, grounding guarantees, verified AI corrections, and roadmap
