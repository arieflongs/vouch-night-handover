# DECISIONS.md — Vouch Night-Shift Handover Service

**Session Log:** Started `2026-12-30 10:42 WIB` → Finished `~12:01 WIB` (~79 minutes of focused work, within the 2-hour budget).

---

## 1. What We Built vs. Deliberately Skipped (and Honest Limits)

### Built
- **Hybrid 4-Layer Pipeline (`POST /handover`)** — Zod validation (`400`) + 512 KiB request abuse guard (`413`), deterministic `07:00:00` timezone cutoff & Verbatim Source Registry, sandboxed Gemini REST API (`gemini-3.5-flash-lite` via native `fetch` + `AbortController` timeout + 1x transient `429`/`503` retry), and Post-LLM Grounding/Temporal/Coverage Verifier.
- **Dual-Runtime Single App** — One Hono app (`src/app.ts`) shared by thin Cloudflare Workers (`src/worker.ts`) and Node.js (`src/node.ts`) entrypoints.
- **Anti-XSS Browser View (`GET /`, `GET /app.js`)** — Date picker (quick 29/30 May buttons + custom date), editable raw JSON/prose payload drawer, empty-feed and XSS probe helpers, loading/error/retry states, action-first item cards, and sticky verbatim **Original Source Evidence Inspector**. Strictly DOM APIs (`createElement`, `textContent`, `replaceChildren`) — zero `innerHTML`, zero inline scripts, plus matching CSP headers in both Hono middleware and `public/_headers`.
- **Structured JSON Logging** — Single-line JSON logs with `requestId`, `hotelId`, `morningDate`, `stage`, counts, `verificationStatus`, `durationMs`, and `why` on errors (zero secrets or stack traces leaked).
- **Focused Vitest Suite** — 40 passing tests across `tests/core.test.ts` and `tests/contract.test.ts` (exact `07:00:00` vs `07:00:01` boundaries, UTC/IANA DST zones, `4xx`/`413`/`5xx` contract matrix, model fallback chain, sanitized upstream errors, prompt-injection collapse sentinel, anti-false-reopen, `ambiguous_date` guard, XSS/CSP/UX checks).
- **Live Cloudflare Workers Deployment** — Deployed to `https://vouch-night-handover.arieflongs.workers.dev` with client-side sample loading (`public/sample/*`), keeping `POST /handover` 100% stateless.

### Deliberately Skipped (and Why)
- **Database / persistence layer** — The brief defines a stateless `POST /handover` contract; adding D1/Postgres inside 2 hours would add schema/migration overhead without improving handover accuracy.
- **React/Vite frontend build** — Plain HTML/JS served same-origin eliminates build tooling and CORS issues while keeping the bundle tiny (258 KiB / 55 KiB gzip).
- **Per-tenant auth & distributed rate limiting** — Out of scope for the 2-hour slice; added stateless body size (`512 KiB`) and input count (`500` events / `200,000` chars prose) guards instead.
- **Playwright E2E runner** — Replaced with fast deterministic Vitest checks on `/`, `/app.js`, CSP headers, and raw HTML verbatim preservation, plus live `curl` verification.

### Honest Limits on Unseen Input
- **Prose date headers** rely on Markdown headings (`## ...`) and common English/ISO date patterns. Undated prose is safely retained with an explicit warning instead of being silently dropped.
- **Resolution matching in `findNewerMatchingResolvedEvent`** matches a newer `resolved` event with the same `type` and either identical `room` or ≥2 shared English topic tokens. Roomless non-English structured events would safely fall back to neutral `pending` recovery rather than risking a missed open issue.
- **LLM non-determinism on Gemini 3.5+**: Google deprecated `temperature: 0` on Gemini 3.5 Flash-Lite, so wording, priority edge calls (e.g., `act` vs `pending` on borderline items), and grouping may vary slightly across repeated calls, though supported facts and verbatim source IDs stay grounded.
- **No external calendar/PMS truth**: Ambiguous dates (e.g., `evt_0014` post-midnight `"tomorrow morning"` vs `evt_0006` `"staying 4 nights"`) are flagged for the manager rather than resolved with guesswork.

---

## 2. How Cross-Night Reconciliation Works

1. **Exact shift cutoff** — `shiftWindowForMorning(morningDate, timezone)` in `src/time.ts` computes `[prevMorningCutoff, shiftEnd]` at `07:00:00` in the hotel's timezone (supports `Z`, fixed offsets `±HH:MM` up to `±14:00`, and IANA DST zones via `Intl.DateTimeFormat`).
2. **Never trust input order** — `buildSourceRegistry` in `src/registry.ts` parses every event timestamp, excludes `> shiftEnd` (`future`), sorts included events strictly by `timestampMs ASC`, and buckets them as `prior` (`<= prevMorningCutoff`) or `tonight` (`(prevMorningCutoff, shiftEnd]`). Prose sections follow the same rule using parsed header morning dates (`Night of Wed 27 May → morning Thu 28 May` ⇒ `2026-05-28`).
3. **Thread merging + deterministic state guard** — The prompt instructs Gemini to merge related structured events and multilingual prose into one thread citing all relevant `refs`. Post-LLM, `src/verifier.ts` enforces a deterministic invariant: if **all** cited refs of an item are `prior`, `newly_resolved` is rewritten to `resolved_earlier` and `new_tonight` is rewritten to `still_open`.

---

## 3. Keeping Every Statement Grounded & Preventing Fabrication

1. **The LLM never authors `sources[id].text`** — `buildSourceRegistry` constructs immutable `evt_*` and `prose_*` records directly from original input. The backend hydrates `sources` verbatim post-LLM; non-English logs (e.g., Mandarin) are translated in `items[].text` while preserving the original verbatim text in `sources`.
2. **Prompt sandboxing** — All events and prose entries are wrapped inside `<untrusted_hotel_logs>...</untrusted_hotel_logs>` with explicit instructions to ignore embedded commands (e.g., `evt_0026` Room 214 guest note attempting to clear items and approve SGD 1000 goodwill credit).
3. **Hard Post-LLM Verification (`502` on failure)** — `src/verifier.ts` throws `GroundingVerificationError` (`HTTP 502`) if:
   - any item cites an excluded future ID (temporal leak blocked),
   - any item has zero valid refs after stripping unknown IDs (hallucination blocked), or
   - the model returns `0` items while unresolved/pending events exist (prompt-injection collapse blocked).
4. **Coverage Safety Net (anti-silent-drop & anti-false-reopen)** — Any `unresolved`/`pending` event missing from model refs is recovered transparently with a warning. If a newer matching `resolved` event exists on the same type/topic (`evt_0008 → evt_0013`), it is surfaced neutrally as `fyi` / `resolved_earlier` (`auto_recovered_verify_resolution`) instead of falsely reopening as `pending / still_open`.
5. **Deterministic Post-Midnight Relative-Date Guard** — Any event logged `00:00–06:59` local time containing `"tomorrow"`/`"明天"` automatically receives flag `ambiguous_date` plus a warning showing both plausible calendar dates (`2026-05-30` vs `2026-05-31` for `evt_0014`).
6. **No fake empty `200` on failure** — Upstream API errors, timeouts, malformed JSON, schema violations, and missing API keys always return `502`/`503`/`504`.

---

## 4. Where AI Helped Most & Verified AI-Produced Changes

AI helped most with rapid Hono/Zod/Vitest scaffolding, enumerating every trap across `data/events.json` and `data/night-logs.md`, checking current library docs via Context7, and drafting the 40-test contract/security matrix.

Concrete AI-produced claims and code changes verified and corrected:

1. **Post-midnight relative date drift & false reopen of resolved events — Commit `c98a272`**
   - *What we checked:* Live `POST /handover` output for `2026-05-30` on Cloudflare Workers against `BRIEF.md` and raw fixtures.
   - *What failed:* (a) The model stated Room 309 checks out *"today (2026-05-30)"* without flagging ambiguity between `evt_0014` (`00:45`, *"tomorrow morning"*) and `evt_0006` (4 nights); (b) our initial coverage safety net falsely reopened `evt_0008` (2nd-floor leak already resolved by `evt_0013` on 29 May) as `pending / still_open` when the model omitted the resolved thread.
   - *Fix & verification:* Added deterministic post-midnight relative-date guard and `findNewerMatchingResolvedEvent` in `src/verifier.ts`, plus tighter Rules #4/#6 in `src/gemini.ts`. Verified via `pnpm test` (`22/22` in `tests/core.test.ts` at that commit; now `40/40`) and live `curl` `2026-05-30` confirming `ambiguous_date` flag + warning (`2026-05-30` vs `2026-05-31`), `evt_0006` OTA mismatch, and `evt_0008` in `fyi / resolved_earlier`.
2. **Gemini model deprecation & deprecated `temperature` parameter — Commit `af31b75`**
   - *What we checked:* Initial live audit against `gemini-2.5-flash` returned HTTP `404` (`no longer available to new users`); cross-checked official Gemini docs via Context7.
   - *Fix & verification:* Migrated to `gemini-3.5-flash-lite`, omitted deprecated `temperature` on Gemini 3.5+, added 1x transient retry for `429`/`503`, and added deterministic `allRefsPrior` state guard. Verified with live 29 & 30 May HTTP `200` runs (`0` verbatim failures).
3. **Timezone validation fall-through — Commit `70a9e82`**
   - *What we checked:* `pnpm test` unit test `isValidTimezone('+15:00')` initially failed (`expected true to be false`) because V8's `Intl.DateTimeFormat` accepted `+15:00` after `parseFixedOffsetMinutes` returned `null`.
   - *Fix & verification:* Updated `isValidTimezone` in `src/time.ts` to validate any string matching `FIXED_OFFSET_RE` strictly via `parseFixedOffsetMinutes` (`±14:00` max); re-ran `pnpm test` (green).
4. **End-to-end Browser QA defects (`http://localhost:8787`) — Commit `1bc8394`**
   - *What we checked:* Manual browser QA after Fase 6 caught 4 real UX/resilience bugs: (a) clicking `Retry` replayed stale `lastPayload` instead of re-reading edited form inputs after fixing broken JSON/`400`; (b) free-tier Gemini calls occasionally hit `429`/`503`/25s timeouts; (c) error banners lacked `400 VALIDATION_ERROR` field details while raw upstream Gemini JSON leaked into `5xx` UI messages, plus `#sampleStatus` stayed stale on `Empty Feed`, subtitle exposed `(anti-XSS DOM rendering)` jargon, and `Append XSS Test Event` could duplicate `evt_xss_test`; (d) `pnpm dev:node` did not auto-load `.env`/`.dev.vars`.
   - *Fix & verification:* Fixed dirty-aware `Retry`, added `GEMINI_FALLBACK_MODELS` (`gemini-3.1-flash-lite,gemini-3.8-flash`) with `30s` default timeout, sanitized `5xx` HTTP messages (keeping raw upstream errors in server logs), surfaced `400` field details, moved/deduplicated `evt_xss_test` inside `<details>`, cleaned operator copy, and added `--env-file-if-exists=.env --env-file-if-exists=.dev.vars` to `dev:node`. Verified with `pnpm typecheck`, `pnpm test` (`40/40`), local `tsx` boot check, and live Workers deploy.

---

## 5. Hours 3–6 Roadmap

1. **Paid Gemini API / Vertex AI with Zero Data Retention (ZDR)** + formal DPA, since front-desk logs contain guest PII (names, passport issues, medical notes).
2. **GitHub Actions CI/CD** running `pnpm typecheck`, `pnpm test`, and preview Workers deploys on every PR, plus a scored regression eval suite over unseen multilingual hotels.
3. **Authentication, per-tenant rate limiting, & persistent store** (Cloudflare D1 or Postgres) for multi-night thread continuity, manager acknowledgements, and full audit trails.
4. **Playwright E2E browser tests** asserting real browser DOM anti-XSS safety, retry flow, and mobile viewport usability.
5. **Async queue/webhook mode** for large properties (>500 events) and structured alerting on spikes in `auto_recovered_coverage` or `LLM_UPSTREAM_ERROR`.

---

## 6. One Thing That Surprised Us

In the very first live deploy on Cloudflare Workers, our deterministic *Coverage Safety Net* simultaneously **proved** the value of hybrid LLM+verifier architecture (immediately catching that the model omitted `evt_0008` on 30 May) **and** exposed a subtle second-order flaw (falsely reopening an already-resolved leak as `pending / still_open`). Deterministic guardrails around LLMs need the same lifecycle nuance as prompts — otherwise a safety net meant to prevent missed tasks can quietly create 7am false alarms.
