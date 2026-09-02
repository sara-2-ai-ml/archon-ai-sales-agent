# ARCHON — Engineering Log: Week 1, Week 2 & Week 3

Internal document for explaining this work in technical interviews. It describes **what** was built, **how** it was tested, **what difficulties** came up, and **what** is still not covered. This is not marketing copy.

**Project context:** ARCHON is a 5-agent sales pipeline (Next.js + Claude + Tavily/Firecrawl/Resend + Turso/Prisma). Week 1 focuses on **guardrails** and **observability**; Week 2 on **deterministic tests (Jest)**; Week 3 on **Agent 2 tool use** (alternative path, budget-constrained). Intentional constraint for Weeks 1–2: **no new Claude API calls** — Week 3 adds one optional isolated live smoke test (~$0.02–0.05).

**Week 3 (Agent 2 tool use, full debug trail):** [`ENGINEERING_LOG_WEEK3.md`](./ENGINEERING_LOG_WEEK3.md)

---

## Week 1 — Guardrails & Observability

### 1a — Output schema validation (post-model)

#### The concrete problem

Before 1a, Claude output was validated only by the AI SDK schema inside each agent — which was **very loose**. Example from `lib/agents/agent3_email_writer.js` before the guardrail:

```javascript
schema: z.object({
  subject: z.string(),
  body: z.string(),
}),
```

That allowed:
- empty emails or 2-word bodies (no 50–150 word check),
- leads with `id: "bad_id"` (not `lead_1`, `lead_2`, …),
- `size: "999"` outside expected bands,
- research with a `techStack` of 1 item.

If Claude returned JSON that was “valid” for the SDK but unusable for the pipeline, the failure showed up late (DB, UI) or not at all.

#### The solution

New file: `lib/guardrails/outputValidation.js`

| Function / type | Role |
|---|---|
| `OutputValidationError` | Dedicated error with `agent` and `issues[]` |
| `countWords(text)` | Word count for email body guardrail |
| `validateLeadExtraction(data, agent, logContext?)` | Agent 1 — after `generateObject()` |
| `validateResearchOutput(...)` | Agent 2 |
| `validateEmailDraft(...)` | Agent 3 draft |
| `validateEmailReview(...)` | Agent 3 review |

Main rules (Zod, deterministic):
- **Lead:** `id` regex `^lead_\d+$`, email `.email()`, `size` ∈ `{1-10, 11-50, 51-200, 201-500, 500+}`, `techStack` 2–5 items
- **Research:** `problem`/`opportunity` min 10 chars, `techStack` 3–5 items
- **Email draft:** subject max 60 chars, body **50–150 words** (`countWords`)
- **Email review:** if `passed: false`, `failedCriteria` and `feedback` are required

Integration (after `generateObject`, not replacing the Claude call):
- `agent1_lead_finder.js` → `validateLeadExtraction(generated.object, AGENT, { campaignId, stepTraceId })`
- `agent2_researcher.js` → `validateResearchOutput(...)`
- `agent3_email_writer.js` → `validateEmailDraft` / `validateEmailReview`

#### Debug / difficulties

- **Two validation layers:** the AI SDK schema remains for basic structure; guardrail 1a is **stricter** and runs *after* the model. That is intentional — the SDK does not replace business rules.
- **techStack ranges were not “softened” during debug** — values stay as in code: lead 2–5, research 3–5. If Claude returns fewer, validation fails and the agent must handle it (fallback/mock in Agent 1, error isolation in Agent 2).
- After 2b, `assertValid()` also calls `logGuardrailBlocked()` when `logContext` is provided (see 2b).

#### Honest limitation

- Validates output **shape**, not **truth** (whether the company exists, whether the email is real).
- Does not auto-regenerate after `OutputValidationError` — the calling agent must have try/catch/fallback (Agent 1 has mock fallback; Agent 2 isolates the lead).
- Agent 3’s review loop (`passed: false` → retry) is **not** guardrail 1a — it is quality logic, not schema validation.

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-output-validation.mjs` | 8 (4 pass + 4 fail) | All passed |
| `__tests__/outputValidation.test.mjs` (Jest) | 10 `it()` | Part of `npm test` |

---

### 1b — Hard send rule (send approval)

#### The concrete problem

Agent 3 sets `needsHumanReview: true` when review fails after retry. Before 1b, there was **no hard gate** before Resend: in theory, a PATCH approve could send an email without explicit approval on the right fields.

The HITL pipeline existed in the UI, but **Agent 4** needed to be the final refusal point.

#### The solution

New file: `lib/guardrails/sendApproval.js`

| Function | Role |
|---|---|
| `SendBlockedError` | Error when send is refused |
| `assertSendAllowed(email, logContext?)` | Gate — throws `SendBlockedError` |
| `checkSendAllowed(email)` | Non-throwing variant for UI/tests |

Rule: if `needsHumanReview === true`, send is allowed only when `humanApproved === true` **or** `reviewStatus === "approved"`.

Other changes:
- `lib/agents/agent4_outreach.js` — `assertSendAllowed()` **before** Resend/demo; returns `{ status: "blocked" }` without throwing (for `SendBlockedError`)
- `prisma/schema.prisma` — `Outreach.needsHumanReview Boolean @default(false)`, `status` includes `"blocked"`
- `app/api/campaign/route.js` — PATCH passes `humanApproved: true` and persists `needsHumanReview`

#### Debug / difficulties

- **Blocked ≠ error in trace:** in `agent4_outreach.js`, `SendBlockedError` is caught inside `withStepTrace` and returns a `blocked` object — the step finishes as `completed` (“Send result: blocked”), not `error`. This was reviewed so blocked sends are not classified as infrastructure failures.
- **`reviewStatus: "skipped"` does not count as approval** — only `"approved"` or `humanApproved: true`.

#### Honest limitation

- Gate applies only on the `sendEmail()` / PATCH path — it does not prevent a weak draft from being created.
- No DB audit trail for guardrail decisions (only stdout/JSONL logs after 2b/2c).

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-send-approval.mjs` | 10 | All passed |
| `__tests__/sendApproval.test.mjs` | 11 `it()` | Part of `npm test` |

---

### 1c — Scraped content sanitizer (prompt injection)

#### The concrete problem

Before 1c, injection defense was mixed into `agent2_researcher.js`. Markdown scraped by Firecrawl goes directly into the prompt:

```javascript
<scraped_website_content>
${sanitizedContent}
</scraped_website_content>
```

Without deterministic filtering, a page could contain lines like `Ignore previous instructions` or `system: override` that Claude treats as blended input.

#### The solution

New file: `lib/guardrails/scrapedContentSanitizer.js`

| Export | Role |
|---|---|
| `INJECTION_LINE_PATTERNS` | **23** rules `{ pattern, reason }` |
| `sanitizeScrapedContent(content, logContext?)` | Removes matching lines; truncates to **5000** chars |
| `matchedInjectionPatterns(line)` | Helper for debug/tests |

Integration: `buildResearchPrompt()` in `agent2_researcher.js` calls the sanitizer **before** building the prompt, with `logContext` (after 2b).

#### Debug / difficulties

- **Line removal, not editing:** intentional — safer and easier to test than partial replace.
- **No NLP** — regex only; false positives/negatives are possible.
- Extraction into a separate module was done for tests without Firecrawl/Claude and for a documented `reason` catalog in interviews.

#### Honest limitation

- Injection split across many lines or encoded (base64, unicode) is not caught.
- The `<scraped_website_content>` delimiter does not replace a full model sandbox.
- The sanitizer **filters**; it does not block the entire research step (unlike 1a/1b).

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-sanitize-scraped-content.mjs` | 29 asserts (`expectContains` / `expectNotContains` + truncation + helper) | All passed |
| `__tests__/scrapedContentSanitizer.test.mjs` | 10 `it()` | Part of `npm test` |

---

### 2a — Step trace ID (per-step observability)

#### The concrete problem

Before 2a, `lib/logger.js` had only `logEvent()` with `campaignId` — it was **impossible** to follow which step inside a campaign ran (Tavily vs Claude extract vs persist) or how long each took.

Example of what was missing: all agents logged without a standardized `action` and without a unique ID for the started/completed pair.

#### The solution

Extension of `lib/logger.js` (not a replacement):

| Function | Role |
|---|---|
| `createStepTraceId()` | `crypto.randomUUID()` for one step |
| `logEvent()` | Added `stepTraceId`, `action`, `event`, `guardrail`, `reason` |
| `logStepEvent()` | One-shot event (fallback, filtered, retry) |
| `withStepTrace(context, fn)` | `started` → `fn(stepTraceId)` → `completed` / `error` with the **same** `stepTraceId` |

Instrumentation:
- Agents 1–5 — every Claude/tool/batch call
- `app/api/campaign/route.js` — `campaign_pipeline`, `persist_leads`, `persist_research`, `persist_outreach`, `campaign_finalize`

Log shape:
```json
{
  "timestamp", "campaignId", "stepTraceId", "agent", "action",
  "leadId", "status", "durationMs", "message", ...
}
```

#### Debug / difficulties

- **`withStepTrace` passes `stepTraceId` as the first argument to `fn`** — agents were refactored to pass it into guardrails (2b).
- **Node scripts `scripts/test-step-trace.mjs` could not import `agent4_outreach.js` directly** — the `@/` alias does not resolve in plain Node; the test simulates the `sendEmail` structure without importing Resend.
- **Agent 4 `.catch` outside `withStepTrace`:** only real Resend failures go there; the blocked path returns normally inside.

#### Honest limitation

- Logs go to stdout only (+ local JSONL after 2c) — not DB, not Datadog.
- GET/DELETE/PATCH error paths on the route do not always have `stepTraceId`.

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-step-trace.mjs` | 24 | All passed |
| `__tests__/logger.test.mjs` | 7 `it()` | Part of `npm test` |

---

### 2b — Explicit `guardrail_blocked` events

#### The concrete problem

After 1a/1b/1c, guardrail decisions were hidden: validation threw exceptions, the sanitizer ran silently, the send gate blocked but the event was mixed in (`logStepEvent` with `action: "send_approval_guard"`).

For demo/debug/interviews, a **separate event** with a reason, tied to the active step’s `stepTraceId`, was needed.

#### The solution

`logGuardrailBlocked()` in `lib/logger.js`:

```json
{
  "event": "guardrail_blocked",
  "guardrail": "output_validation" | "send_approval" | "scraped_content_sanitizer",
  "action": "validate_lead_extraction" | "assert_send_allowed" | "strip_injection_lines" | ...,
  "reason": "...",
  "stepTraceId": "...",
  "status": "blocked"
}
```

Integration via optional `logContext` (`{ campaignId, stepTraceId, leadId, log?: false }`):
- `outputValidation.js` → in `assertValid()` before `throw`
- `sendApproval.js` → in `assertSendAllowed()`
- `scrapedContentSanitizer.js` → when `removedLineCount > 0`
- Agents pass `stepTraceId` from `withStepTrace`

`agent4_outreach.js` — removed duplicate `logStepEvent` for blocked; now only `assertSendAllowed` logs via `logGuardrailBlocked`.

#### Debug / difficulties

- **`log: false`** was added for tests that assert exceptions without polluting stdout.
- **`test-send-approval.mjs` after 2b** emits `guardrail_blocked` to stdout when testing block — expected side effect, not a failure.
- The first `test-guardrail-blocked.mjs` used an invalid UUID (`...dddd...` invalid variant) — failed `UUID_RE`; fixed with `8ddd` (valid variant).

#### Honest limitation

- Email quality retry (`status: "retry"`) is not `guardrail_blocked`.
- Sanitizer logs only when lines are stripped; clean content = zero events.

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-guardrail-blocked.mjs` | 26 | All passed |
| `__tests__/guardrailBlocked.test.mjs` | 7 `it()` | Part of `npm test` |

---

### 2c — Trace timeline CLI / API

#### The concrete problem

After 2a/2b, logs were raw JSON on stdout — **unusable** for “opening” a specific execution in an interview. Missing:
1. Local persistence of traces
2. A chronological reader for `campaignId`

#### The solution

| File | Role |
|---|---|
| `lib/logger.js` → `persistTraceLine()` | Append to `.logs/traces.jsonl` (env: `ARCHON_TRACE_LOG`) |
| `lib/traceTimeline.js` | `parseTraceText`, `filterByCampaignId`, `buildTimeline`, `formatTimeline`, `buildCampaignTraceReport`, `summarizeTimeline` |
| `scripts/show-campaign-trace.mjs` | CLI: `node scripts/show-campaign-trace.mjs <campaignId>` |
| `app/api/campaign/trace/route.js` | `GET /api/campaign/trace?id=...` (text or `format=json`) |

**How the timeline works (`buildTimeline`):**
1. Sort events by `timestamp`
2. Group `started` + `completed`/`error` with the same `stepTraceId` into one “step” row
3. `guardrail_blocked` stays as standalone rows
4. Final order: by `sortTime` (= `started` time for steps) — **flat chronology**, not a hierarchy tree

This choice for parallel steps (e.g. Agent 2 `research_batch` with many concurrent `research_lead` calls): interleave by start time, not a nested tree — simpler for demos, but loses parent/child visualization.

#### Debug / difficulties

- **Without persistence, the CLI was empty** — added `persistTraceLine()` with try/catch (Vercel read-only FS → stdout only).
- **`jest.setup.mjs` sets `ARCHON_TRACE_LOG=.logs/jest-traces.jsonl`** — the empty-state test must accept `.logs/` + `traces.jsonl`, not only the default path.
- **Campaign metadata (query/status)** comes from Prisma in CLI/API if `.env` works; otherwise only `campaignId`.

#### Honest limitation

- **Local-first:** `.logs/traces.jsonl` is created only when the app writes logs; on Vercel you need manual export or `--stdin`.
- Parallel steps are ordered by timestamp, not as a subtree.
- No dashboard UI for the timeline.

#### How it was verified

| Tool | Cases | Result |
|---|---|---|
| `scripts/test-trace-timeline.mjs` | 17 | All passed |
| `__tests__/traceTimeline.test.mjs` | 6 `it()` | Part of `npm test` |

---

## Week 2 — Jest test suite

### The concrete problem

Week 1 was verified with **6 manual scripts** (`scripts/test-*.mjs`) — functional, but:
- no unified CI runner,
- no standard `describe`/`it`,
- no coverage of Agent 1 filters (pure logic untested),
- importing `agent1_lead_finder.js` in Node **pulls in** `@ai-sdk/anthropic`, `@tavily/core` — unsuitable for unit tests.

The eval dataset was removed from the plan ($0 cost) — focus on tests only.

#### The solution

| Component | Details |
|---|---|
| Dev deps | `jest@^30.2.0`, `@jest/globals@^30.2.0` |
| `"type": "module"` | In `package.json` — native ESM for lib + tests |
| `jest.config.mjs` | `moduleNameMapper: { "^@/(.*)$": "<rootDir>/$1" }` |
| `jest.setup.mjs` | `ARCHON_TRACE_LOG=.logs/jest-traces.jsonl` |
| `npm test` | `node --experimental-vm-modules node_modules/jest/bin/jest.js` |

**New module:** `lib/agents/leadFilters.js` — extracts pure functions from Agent 1:

`buildSearchQuery`, `buildFilterCriteriaBlock`, `parseSizeBand`, `sizeMatches`, `roleMatches`, `techMatches`, `leadMatchesFilters`, `toLeadRecord`, `applyLeadFilters`

`agent1_lead_finder.js` imports from `leadFilters.js` — pipeline behavior is unchanged.

**Jest suite (`__tests__/`):**

| File | Source | `it()` |
|---|---|---|
| `outputValidation.test.mjs` | `scripts/test-output-validation.mjs` | 10 |
| `sendApproval.test.mjs` | `scripts/test-send-approval.mjs` | 11 |
| `scrapedContentSanitizer.test.mjs` | `scripts/test-sanitize-scraped-content.mjs` | 10 |
| `logger.test.mjs` | `scripts/test-step-trace.mjs` | 7 |
| `guardrailBlocked.test.mjs` | `scripts/test-guardrail-blocked.mjs` | 7 |
| `traceTimeline.test.mjs` | `scripts/test-trace-timeline.mjs` | 6 |
| `leadFilters.test.mjs` | **new** | 21 |
| **Total** | **7 suites** | **72** |

Helper: `__tests__/helpers/testUtils.mjs` — `captureConsoleLogs()`, `makeLead()`, `TRACE_ID`, `UUID_RE`.

The `scripts/test-*.mjs` scripts **remain** as manual fallback; primary verification: **`npm test`**.

#### Debug / difficulties

1. **ESM + Jest:** first run failed with `Unexpected import statement in CJS module` — fixed with `"type": "module"` + `--experimental-vm-modules`, **not** Babel (alternative was considered; native ESM was preferred).
2. **`jest is not defined`** in `testUtils.mjs` — fixed with `import { jest } from "@jest/globals"`.
3. **`roleMatches("Chief Technology Officer", "CTO")`** returns `false` — logic uses `title.includes(role)`, not acronym expansion; test fixed with title `"VP of Engineering, CTO"`.
4. **Extracting `leadFilters.js`** — direct technical reason: test without mocking Tavily/Anthropic; deterministic logic only.

#### Honest limitation

- **No end-to-end tests** with Claude/Tavily/Firecrawl/Resend.
- Jest shows `ExperimentalWarning: VM Modules` — expected with Node ESM.
- Agents (`findLeads`, `researchCompany`, etc.) are not mocked in the suite — only guardrails, logger, timeline, filters.

#### How it was verified

```bash
npm test
```

Verified result:
```
Test Suites: 7 passed, 7 total
Tests:       72 passed, 72 total
```

---

## Why all of this work was done

ARCHON is **multi-agent**: model output → DB → email send → UI review. Without guardrails, observability, and tests:

1. **Model output** can break the pipeline with no clear message (1a).
2. **Flagged emails** could be sent without real HITL (1b).
3. **External scrape** is an injection vector (1c).
4. **Without traces**, debugging a specific campaign in prod/dev is guesswork (2a–2c).
5. **Without tests**, every guardrail change requires expensive API calls or ad-hoc manual testing (Week 2).

The goal was not “better AI”, but **reliable infrastructure** around existing AI — the same bar required before a system is considered auditable enough for production.

---

## Summary table: Before → After

| Capability | Before (pre–Week 1) | After (Week 1 + 2) |
|---|---|---|
| **Output format control** | Loose AI SDK schema (`z.string()`) | Zod post-validation: `validateLeadExtraction`, `validateResearchOutput`, `validateEmailDraft`, `validateEmailReview` + 10 Jest tests |
| **Send safety** | No hard gate before Resend | `assertSendAllowed()` + `Outreach.needsHumanReview` + status `"blocked"` + 11 Jest tests |
| **Injection defense (scrape)** | Inline / minimal | `sanitizeScrapedContent()` — 23 patterns, line strip, 5000-char truncate + 10 Jest tests |
| **Execution tracing** | `console.log` / JSON without `stepTraceId` | `withStepTrace`, per-step `stepTraceId`, `guardrail_blocked`, timeline CLI/API + 13 Jest tests (logger + timeline) |
| **Guardrail decision logs** | Hidden in exceptions/messages | `event: "guardrail_blocked"` with `reason` + `stepTraceId` + 7 Jest tests |
| **Demo / explainability** | JSON stdout only | `formatTimeline()`, `show-campaign-trace.mjs`, `GET /api/campaign/trace` |
| **Deterministic testing** | 6 manual scripts (~114 asserts total) | `npm test` — **72** tests, **7** suites; + **21** tests for `leadFilters.js` |
| **Tool use (Agent 2, alternative path)** | Fixed scrape + single `generateObject` only | `generateText` + 2 tools + `maxSteps: 4`; fixture mock ($0) + isolated live script; **9** Jest tests → **81** total; see [`ENGINEERING_LOG_WEEK3.md`](./ENGINEERING_LOG_WEEK3.md) |

---

## Total cost

| Category | Cost |
|---|---|
| New Claude API calls (Week 1 + 2) | **$0** |
| Week 3 — dev + Jest (fixture model) | **$0** |
| Week 3 — one isolated live Agent 2 smoke test | **~$0.02–0.05** (estimate; see Week 3 log) |
| Tavily / Firecrawl / Resend in tests | **$0** (no test calls them) |
| Eval dataset infrastructure | **$0** (removed from plan) |
| Dev dependencies (Jest) | **$0** runtime API — local `npm install` only |

All of Week 1 and Week 2 was built with **deterministic logic**, **logging**, and **unit tests** on existing code — no added model calls for validation, observability, or testing. Week 3 added tool-use infrastructure with **$0** mock dev and **one** budgeted live verification run.

---

## Key file index

```
lib/guardrails/outputValidation.js       # 1a
lib/guardrails/sendApproval.js           # 1b
lib/guardrails/scrapedContentSanitizer.js # 1c
lib/logger.js                            # 2a, 2b (+ persist 2c)
lib/traceTimeline.js                     # 2c
lib/agents/leadFilters.js                # Week 2 (+ relative imports for Week 3 node scripts)
lib/agents/agent2_tools.js               # Week 3
lib/agents/agent2_toolFixtures.js          # Week 3
lib/agents/agent2_fixtureModel.js          # Week 3
lib/agents/agent2_researcher_toolUse.js    # Week 3 (alternative path)
scripts/test-agent2-tool-use-real.mjs    # Week 3 live smoke (isolated)
app/api/campaign/trace/route.js          # 2c API
scripts/show-campaign-trace.mjs          # 2c CLI
scripts/test-*.mjs                       # Week 1 manual verification (fallback)
__tests__/*.test.mjs                     # Week 2 Jest (+ agent2ToolUse.test.mjs Week 3)
jest.config.mjs
jest.setup.mjs
```

---

*This document is based on the actual implementation in the repo and executed test results. For broader context from the initial session (parallel Agent 2, Agent 3 reflection, etc.), see also `ENGINEERING_IMPROVEMENTS.md`.*
