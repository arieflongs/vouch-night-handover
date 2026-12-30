# GEMINI.md

Follow [AGENTS.md](AGENTS.md) as the single source of truth for architecture, invariants, commands, and git workflow.

## Gemini Runtime Conventions
- **Transport**: Direct Gemini REST API via native `fetch` (no heavy SDK) for identical behavior on Cloudflare Workers and Node.js:
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
- **Model & Determinism**: Default `gemini-3.5-flash-lite` (configured via `GEMINI_MODEL`), strict structured JSON output schema (`responseMimeType: "application/json"` + `responseSchema`). Note: `gemini-2.5-flash` returns HTTP 404 for new keys and Gemini 3.5+ deprecates `temperature`/`top_p`/`top_k`, so sampling overrides are omitted.
- **Secrets**:
  - Read `GEMINI_API_KEY` from Worker `env` bindings (`wrangler secret put GEMINI_API_KEY` in production, `.dev.vars` locally).
  - On Node.js, read from `process.env.GEMINI_API_KEY`.
  - Send via `x-goog-api-key` header (not query string, to avoid leaking in URL logs).
  - Never print, log, or commit `GEMINI_API_KEY`.
- **Prompt Safety**:
  - Always place untrusted `events` and `proseText` inside `<untrusted_hotel_logs>...</untrusted_hotel_logs>`.
  - Never let the model author `sources[id].text`; the backend hydrates verbatim evidence after grounding verification.
  - Abort slow requests with `AbortController` and surface failures as HTTP `5xx`.
