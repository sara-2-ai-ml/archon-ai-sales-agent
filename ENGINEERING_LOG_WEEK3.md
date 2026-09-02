# ARCHON — Engineering Log: Week 3 (Agent 2 Tool Use)

Internal document for explaining this work in technical interviews. It describes **what** was built, **how** it was tested, **what errors** came up along the way (not just the final clean state), and **what** is still not covered. This is not marketing.

**Project context:** ARCHON is a 5-agent sales pipeline (Next.js + Claude + Tavily/Firecrawl/Resend + Turso/Prisma). After Week 1 (guardrails + observability) and Week 2 (Jest, 72 tests), Week 3 adds **tool use** for Agent 2 — under a **$0.50 total** budget constraint and a requirement that mock-based development stay at **$0 Claude**.

**Related:** Week 1 & 2 → [`ENGINEERING_LOG_WEEK1_2.md`](./ENGINEERING_LOG_WEEK1_2.md)

---

## 1. Context — why Week 3 happened

### What was missing before

The existing Agent 2 (`lib/agents/agent2_researcher.js`) runs on a **fixed flow**:

1. Firecrawl (or fallback) fetches markdown **before** Claude is called.
2. Claude is called with **`generateObject()`** — a single call, no dynamic decision-making.
3. The model **does not choose** when to scrape, when to check filters, or how many steps to take.

That is fundamentally different from **tool use**, where Claude:
- reads the lead context,
- **decides itself** which tool to call (`scrape_website`, `check_filter_match`, …),
- receives the tool result,
- then continues or produces the final brief.

Before Week 3, ARCHON had guardrails (Week 1) and deterministic tests (Week 2), but **no tool-use loop** — only “Claude returns fixed JSON after a predetermined scrape”.

### Why Agent 2, not Agent 1 or 3

| Agent | Why not the Week 3 tool-use priority |
|---|---|
| **Agent 1** (lead finder) | Tavily + structured extraction; filters are already deterministic in `leadFilters.js` (Week 2). Tool use here would add unnecessary Tavily calls. |
| **Agent 3** (email writer) | Creative output + review loop; higher cost risk (many rounds). |
| **Agent 2** (researcher) | **External scrape** + **“is this lead worth it?”** are naturally tool-shaped; Week 1c (sanitizer) and 1a (`validateResearchOutput`) tie directly to this step; one isolated test cost is predictable (~$0.02–0.03). |

Agent 2 was where tool use added the most value with the least budget risk.

### The $0.50 budget — how it shaped design

The **$0.50 TOTAL** constraint (not $0.50 “per test”) drove concrete decisions:

| Decision | Reason |
|---|---|
| **Only 2 tools** (`scrape_website`, `check_filter_match`), not 4 | Each tool adds context tokens and model steps → unpredictable cost. |
| **`maxSteps: 4`** (`stopWhen: stepCountIs(4)`) | Hard cap: even if the model “loops”, it cannot exceed ~4 Claude calls per research run. |
| **Mock/fixture before live** | All of Week 3 was built with a `LanguageModelV3` fixture — **$0** during dev and CI. |
| **Isolated test**, not `POST /api/campaign` | Full pipeline calls Agents 1, 2, 3, 5 → **3–6× more expensive** than Agent 2 alone. |
| **Guard `AGENT2_TOOL_USE_ALLOW_REAL=yes`** | Prevents accidental Claude calls from the script or agent during dev. |
| **ALTERNATIVE path** (`agent2_researcher_toolUse.js`) | Prod pipeline untouched; experiment does not risk full-campaign regression. |

---

## 2. Solution architecture

### New files (Week 3)

```
lib/agents/agent2_tools.js              # 2 tools + injectable scrape
lib/agents/agent2_toolFixtures.js       # Static Claude steps for $0 tests
lib/agents/agent2_fixtureModel.js       # Mock LanguageModelV3
lib/agents/agent2_researcher_toolUse.js # Entry point — tool-use loop (ALTERNATIVE)
scripts/test-agent2-tool-use-real.mjs # Isolated live smoke test
__tests__/agent2ToolUse.test.mjs        # 9 Jest tests
```

**Main pipeline untouched:** `app/api/campaign/route.js` still imports `agent2_researcher.js`, not `agent2_researcher_toolUse.js`.

### The two tools — why exactly these

#### `scrape_website`

- **Purpose:** Replaces the predetermined scrape in `agent2_researcher.js` with a model decision — Claude calls scrape **when** a website exists.
- **Execute:** Calls `scrapeWebsiteFn` (default: Firecrawl if `FIRECRAWL_API_KEY`, otherwise mock text).
- **Week 1c guardrail:** Markdown goes through `sanitizeScrapedContent()` before returning to the model.
- **Tool output:** `{ success, url, markdown, sanitizedLength, source?, error? }`.

#### `check_filter_match`

- **Purpose:** Connects campaign filters (`companySize`, `targetRole`, `techStack`) to research — logic extracted in Week 2 (`leadMatchesFilters` from `leadFilters.js`).
- **Execute:** Takes optional `inferredTechStack` from scrape; checks match; returns `{ matches, leadId, reasons, ... }`.
- **Why as a tool:** The model can decide to check filters **after** scraping, with tech inferred from the page — not only the initial `lead.techStack`.

Name export: `AGENT2_TOOL_NAMES = ["scrape_website", "check_filter_match"]` — Jest verifies **exactly two**, no more.

### The tool-use loop

Entry point: `researchCompanyWithTools(lead, filters, logContext, options)` in `agent2_researcher_toolUse.js`.

```javascript
generateText({
  model,                    // fixture | anthropic("claude-sonnet-4-5-20250929")
  system: RESEARCH_SYSTEM_PROMPT,
  prompt: buildInitialPrompt(lead, filters),
  tools: createAgent2Tools({ lead, filters, scrapeWebsiteFn, logContext }),
  stopWhen: stepCountIs(AGENT2_MAX_TOOL_STEPS),  // AGENT2_MAX_TOOL_STEPS = 4
  output: Output.object({ schema: researchOutputSchema }),  // live only, not fixture
})
```

**After the loop:**
1. `extractResearchFromResult(result)` — JSON from `result.output` (live) or `result.steps[].text` (fixture).
2. `validateResearchOutput(...)` — Week 1a guardrail (3–5 tech, min chars, etc.).
3. Return with `meta: { mode, stepCount, toolNamesUsed, steps, stoppedReason }`.

**Observability (Week 2a/2b):** `withStepTrace` for `research_lead_toolUse` and `claude_tool_use_loop`; `logStepEvent` for `tool_use_fixture_mode` and `tool_use_max_steps`; `logGuardrailBlocked` when validation fails.

### Mock/fixture system ($0 Claude)

#### `agent2_toolFixtures.js`

| Content | Role |
|---|---|
| `HAPPY_PATH_FIXTURE_STEPS` | 3 steps: `scrape_website` → `check_filter_match` → text JSON |
| `FIXTURE_RESEARCH_JSON` | Expected brief after validation |
| `INFINITE_TOOL_FIXTURE_STEPS` | 6× tool-call only (for max-steps testing — not used in final test; test uses inline 4-step array) |
| `mockScrapeWebsite(url)` | Deterministic scrape without Firecrawl |

#### `agent2_fixtureModel.js`

Implements a minimal **`LanguageModelV3`**:

- `provider: "fixture"`, `modelId: "agent2-fixture-model"`
- `doGenerate()` — reads step `steps[counter]`:
  - `type: "tool-call"` → `{ content: [{ type: "tool-call", toolName, input }], finishReason: "tool-calls" }`
  - `type: "text"` → `{ content: [{ type: "text", text }], finishReason: "stop" }`
- `doStream()` — throws (not needed for tests)

**Why a LanguageModelV3 mock, not jest.mock('@ai-sdk/anthropic'):**
- Tests the full **`generateText` + tool routing + `stopWhen`** — not just execute functions.
- AI SDK v6 exposes `MockLanguageModelV3` in `ai/test`, but our fixture is **step-by-step controllable** (static step array) and supports injecting `fixtureSteps` into `researchCompanyWithTools`.

### Why an ALTERNATIVE path, not direct integration

1. **Budget** — integrating into `route.js` would force testing through the full campaign.
2. **Regression risk** — `agent2_researcher.js` works in prod; tool use is an experiment.
3. **Interviews** — shows judgment: “feature flag / parallel path” before replacing the existing flow.

---

## 3. Every error and debug step along the way

This section documents the **real journey**, not just the final state.

### 3.1 — Jest: 3 tests failed after initial implementation

Command:
```bash
npm test -- __tests__/agent2ToolUse.test.mjs
```

Initial result:
```
Tests: 3 failed, 5 passed, 8 total
```

#### Failure A — happy path: `result.error === true`

```
Expected: undefined
Received: true
```

Later debug message:
```
fixture: No output generated. | steps=[
  {"step":1,"toolCalls":["scrape_website"],"hasText":false},
  {"step":2,"toolCalls":["check_filter_match"],"hasText":false},
  {"step":3,"toolCalls":[],"hasText":true}
]
```

**Interpretation:** The loop ran 3 steps correctly (scrape → filter → text), but `researchCompanyWithTools` returned `stoppedReason: "validation_failed"`, `message: "No output generated."` — **output extraction** failed, not the tools.

#### Failure B — max steps: expected `max_steps`, got `validation_failed`

```
Expected: "max_steps"
Received: "validation_failed"
```

**Cause:** With 4 tool-call-only steps, no exception was thrown — but no valid output was produced either; early logic classified it as `validation_failed` because `stepCount (4) >= maxSteps` was not handled before validation.

**Fix:** In `extractResearchFromResult` catch + check `stepCount >= AGENT2_MAX_TOOL_STEPS` → `stoppedReason: "max_steps"`.

#### Failure C — injectable model: `result.meta` undefined

```
TypeError: Cannot read properties of undefined (reading 'mode')
```

**Same root cause** as A — the function returned an error object before `meta` was created.

---

### 3.2 — AI SDK bug: `AI_NoOutputGeneratedError` and the `result.output` getter

#### When this error occurs (AI SDK v6)

In `generateText`, when **`output: Output.object(...)` is not used**, the `result.output` property is a **getter** that throws:

```
AI_NoOutputGeneratedError: No output generated.
```

It does not return `undefined` — an **exception is thrown** as soon as `result.output` is read.

#### Why it happened here specifically

1. In **fixture mode**, we intentionally **do not** set `Output.object` (the fixture model returns JSON as plain text on step 3).
2. Initial code:
   ```javascript
   if (result.output && typeof result.output === "object") {
     return result.output;
   }
   ```
3. Merely checking `result.output` **threw** `AI_NoOutputGeneratedError`, caught as `extractError` with message `"No output generated."`.

#### How it was fixed

```javascript
function extractResearchFromResult(result) {
  let structuredOutput;
  try {
    structuredOutput = result.output;
  } catch {
    structuredOutput = undefined;
  }
  // ... then read result.text or result.steps[i].text
}
```

**Interview takeaway:** In AI SDK v6, do not assume `.output` is nullable — it may be a getter that throws.

---

### 3.3 — Second bug: empty `result.text`, but non-empty `result.steps[2].text`

After the getter fix, the happy path **still** failed with `"No output generated."`.

Debug with a dedicated Jest test:
```javascript
expect(raw.steps[2].text).toContain("Scaling outbound");  // PASSES
```

But top-level `result.text` was **empty** after the tool loop.

**Fix:** In `extractResearchFromResult`, fallback that reads text from the last step:
```javascript
for (let i = result.steps.length - 1; i >= 0; i -= 1) {
  const stepText = result.steps[i].text?.trim();
  if (stepText) { text = stepText; break; }
}
```

**Reason:** With multi-step tool loops, the AI SDK does not always aggregate all text into `result.text` — content stays in `steps[n].text`.

---

### 3.4 — `Output.object` + fixture model (why fixture mode skips it)

With `output: Output.object({ schema })` enabled, the fixture model **does not** populate `result.output` — JSON stays only as a text step. Hence:

```javascript
if (!isFixture) {
  generateOptions.output = Output.object({ schema: researchOutputSchema });
}
```

Fixture mode also adds a system prompt instruction: *“Return the final research brief as a single JSON object…”*.

---

### 3.5 — Import error: `ERR_MODULE_NOT_FOUND` for `@/lib`

#### Exact message from terminal (live test #1, zero Claude cost)

```
Live test failed: Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/lib' imported from
C:\Users\User\Downloads\11\Sales_agent\lib\agents\agent2_researcher_toolUse.js
    at Object.getPackageJSONURL (node:internal/modules/package_json_reader:301:9)
    ...
  code: 'ERR_MODULE_NOT_FOUND'
```

#### Why it happened

| Runtime | Resolves `@/lib/...`? |
|---|---|
| **Next.js** | Yes — `jsconfig.json`: `"@/*": ["./*"]` |
| **Jest** | Yes — `jest.config.mjs`: `moduleNameMapper: { "^@/(.*)$": "<rootDir>/$1" }` |
| **`node scripts/....mjs` directly** | **No** — Node ESM does not know aliases without a loader/custom resolver |

The script `test-agent2-tool-use-real.mjs` dynamically imports `agent2_researcher_toolUse.js` **outside** Next.js → failure **before** any Anthropic call (**$0**).

The same issue appeared with `node -e "import ..."` during internal debug — same `ERR_MODULE_NOT_FOUND`.

#### Files affected and changes (full list)

**1. `lib/agents/agent2_researcher_toolUse.js`**

| Before | After |
|---|---|
| `from "@/lib/logger"` | `from "../logger.js"` |
| `from "@/lib/guardrails/outputValidation"` | `from "../guardrails/outputValidation.js"` |
| `from "@/lib/agents/agent2_tools"` | `from "./agent2_tools.js"` |
| `from "@/lib/agents/agent2_fixtureModel"` | `from "./agent2_fixtureModel.js"` |

**2. `lib/agents/agent2_tools.js`**

| Before | After |
|---|---|
| `from "@/lib/guardrails/scrapedContentSanitizer"` | `from "../guardrails/scrapedContentSanitizer.js"` |
| `from "@/lib/agents/leadFilters"` | `from "./leadFilters.js"` |

**3. `lib/agents/leadFilters.js`** *(required — imported by `agent2_tools.js`)*

| Before | After |
|---|---|
| `from "@/lib/logger"` | `from "../logger.js"` |

**Note:** Other agents (`agent1_lead_finder.js`, `agent2_researcher.js`, etc.) **still use** `@/` — they work in Next.js; only the Week 3 chain that must run under plain `node` was switched to relative imports.

#### Verification after fix

```powershell
node scripts/test-agent2-tool-use-real.mjs
# → Refusing to call Claude API (AGENT2_TOOL_USE_ALLOW_REAL guard) — import OK

$env:AGENT2_TOOL_USE_ALLOW_REAL="yes"
node scripts/test-agent2-tool-use-real.mjs
# → Reaches "Agent 2 tool-use — isolated live test" and Claude calls
```

---

### 3.6 — The `AGENT2_TOOL_USE_ALLOW_REAL` guard

#### What happened before

The script only checked `ANTHROPIC_API_KEY`. Any `node scripts/test-agent2-tool-use-real.mjs` with a key present would **consume budget** — with no explicit opt-in.

#### How it works now

In `scripts/test-agent2-tool-use-real.mjs`:

```javascript
if (process.env.AGENT2_TOOL_USE_ALLOW_REAL !== "yes") {
  console.error(`
Refusing to call Claude API.
...
To proceed, set:
  AGENT2_TOOL_USE_ALLOW_REAL=yes
`);
  process.exit(1);
}
```

**Safety gate:** Two conditions for live — `ANTHROPIC_API_KEY` **and** `AGENT2_TOOL_USE_ALLOW_REAL=yes`.

During development, the agent **never** ran this script with `yes` — only the user did.

---

### 3.7 — First real (live) test result after the import fix

This is the **full log** from the user’s terminal (`2026-08-28`, after fixing imports). Default website: `https://example.com` (no `FIRECRAWL_API_KEY` → mock scrape with 2 techs: React, PostgreSQL).

#### Trace events (stdout JSON lines)

```json
{"timestamp":"2026-08-28T12:08:35.811Z","event":null,"campaignId":"live_smoke_test","stepTraceId":"925d3476-f92d-4205-ac3c-e48a38032a1a","agent":"agent2_researcher_toolUse","guardrail":null,"action":"research_lead_toolUse","leadId":"lead_1","status":"started","durationMs":null,"reason":null,"errorType":null,"message":"Tool-use research for Acme Analytics"}
```

```json
{"timestamp":"2026-08-28T12:08:35.824Z","event":null,"campaignId":"live_smoke_test","stepTraceId":"3fba4b3b-8714-4dc1-b99a-77a54b367df2","agent":"agent2_researcher_toolUse","guardrail":null,"action":"claude_tool_use_loop","leadId":"lead_1","status":"started","durationMs":null,"reason":null,"errorType":null,"message":"Claude tool loop (max 4 steps)"}
```

```json
{"timestamp":"2026-08-28T12:08:58.763Z","event":null,"campaignId":"live_smoke_test","stepTraceId":"3fba4b3b-8714-4dc1-b99a-77a54b367df2","agent":"agent2_researcher_toolUse","guardrail":null,"action":"claude_tool_use_loop","leadId":"lead_1","status":"completed","durationMs":22939,"reason":null,"errorType":null,"message":"Tool loop finished in 3 step(s)"}
```

```json
{"timestamp":"2026-08-28T12:08:58.765Z","event":"guardrail_blocked","campaignId":"live_smoke_test","stepTraceId":"925d3476-f92d-4205-ac3c-e48a38032a1a","agent":"agent2_researcher_toolUse","guardrail":"output_validation","action":"validate_research_output","leadId":"lead_1","status":"blocked","durationMs":null,"reason":"validate_research_output failed validation: techStack: need at least 3 technologies","errorType":null,"message":"validate_research_output failed validation: techStack: need at least 3 technologies"}
```

```json
{"timestamp":"2026-08-28T12:08:58.766Z","event":null,"campaignId":"live_smoke_test","stepTraceId":"925d3476-f92d-4205-ac3c-e48a38032a1a","agent":"agent2_researcher_toolUse","guardrail":null,"action":"research_lead_toolUse","leadId":"lead_1","status":"completed","durationMs":22955,"reason":null,"errorType":null,"message":"Tool-use research completed for Acme Analytics"}
```

#### Final object printed by the script

```json
{
  "leadId": "lead_1",
  "companyName": "Acme Analytics",
  "error": true,
  "stoppedReason": "validation_failed",
  "message": "validate_research_output failed validation: techStack: need at least 3 technologies",
  "steps": [
    { "step": 1, "toolCalls": ["scrape_website"], "hasText": false },
    { "step": 2, "toolCalls": ["check_filter_match"], "hasText": false },
    { "step": 3, "toolCalls": [], "hasText": true }
  ],
  "toolNamesUsed": ["scrape_website", "check_filter_match"]
}
```

```
Elapsed: 22955ms
Live test finished with error flag.
```

#### Why this result is **SUCCESS**, not failure

1. **Live tool loop worked:** 3 steps, ~23s, both tools were called — Claude made real decisions, not fixture.
2. **`guardrail_blocked` logged correctly** (Week 2b): `guardrail: "output_validation"`, `action: "validate_research_output"`, with `stepTraceId` from the `research_lead_toolUse` step.
3. **Week 1a rules applied after tool-use:** `researchOutputSchema` requires `techStack` with **3–5** technologies (`outputValidation.js`: `.min(3, "need at least 3 technologies")`). Mock scrape for `example.com` yields ~2 techs (`React`, `PostgreSQL`); the model produced a brief with a short `techStack` → **intentional rejection**.
4. **Week 1 + Week 3 integration:** Tool use does not bypass guardrails — post-model validation remains the “final gate” even when data comes from tool results.
5. **Script exited with code 1** because `result.error === true` — correct smoke-test behavior; it does not mean the tool-use infrastructure failed.

**What’s missing for a live “happy path”:** A richer scrape URL (`AGENT2_TEST_URL`), or `FIRECRAWL_API_KEY`, or a prompt that forces the model to infer ≥3 techs — or relaxing the schema (product decision, out of Week 3 scope).

---

### 3.8 — Other small errors during build

| # | Problem | Message / symptom | Fix |
|---|---|---|---|
| 1 | Missing `afterEach` in test | ReferenceError in Jest | `import { afterEach } from "@jest/globals"` |
| 2 | Debug with `node -e` | `ERR_MODULE_NOT_FOUND: '@/lib'` | Used Jest only for debug after fix |
| 3 | `console.log` in Jest | Output not shown | Used `throw new Error(JSON.stringify(result))` for debug |
| 4 | Temporary diagnostic tests | 2× extra `it()` for `generateText` | Removed after fix; kept 1 `extractResearchFromResult` test |
| 5 | Outer trace `completedMessage` | “completed” even when `error: true` | Accepted — `research_lead_toolUse` step completes as a trace step, not as business success |

---

## 4. How it was tested

### Jest — final count

```bash
npm test
```

```
Test Suites: 8 passed, 8 total
Tests:       81 passed, 81 total
```

| Before Week 3 | After Week 3 |
|---|---|
| 7 suites, **72** tests | 8 suites, **81** tests (**+9**) |

New file: `__tests__/agent2ToolUse.test.mjs`

### What each `it()` tests (9 tests)

| # | Test name | What it verifies |
|---|---|---|
| 1 | `exports exactly two tool names` | `AGENT2_TOOL_NAMES === ["scrape_website", "check_filter_match"]` |
| 2 | `scrape_website returns sanitized markdown via mock fn` | Mock scrape; sanitizer strips injection lines |
| 3 | `check_filter_match reports match for aligned lead` | Lead + filters match |
| 4 | `check_filter_match reports mismatch for wrong role` | `HR Manager` vs filter `CTO` → `matches: false` |
| 5 | `enforces max tool steps constant of 4` | `AGENT2_MAX_TOOL_STEPS === 4` |
| 6 | `extractResearchFromResult parses fixture loop output` | `generateText` + fixture → parse JSON |
| 7 | `completes happy-path scrape → filter → brief with fixture model ($0)` | E2E fixture: fields + `meta.mode: "fixture"` + trace events |
| 8 | `stops without Claude when fixture exhausts at max steps` | 4× tool-call → `stoppedReason: "max_steps"` |
| 9 | `uses injectable fixture LanguageModel directly` | `options.model` with `provider: "fixture"` |

**Jest cost:** $0 Claude (fixture model).

### The single real (live) test

**Prerequisites:**

| Variable | Required? |
|---|---|
| `ANTHROPIC_API_KEY` | Yes — in `.env.local` |
| `AGENT2_TOOL_USE_ALLOW_REAL=yes` | Yes — explicit opt-in |
| `FIRECRAWL_API_KEY` | No — without it, mock scrape |
| `AGENT2_TEST_URL` | No — default `https://example.com` |

**Command (PowerShell):**

```powershell
$env:AGENT2_TOOL_USE_ALLOW_REAL="yes"
node scripts/test-agent2-tool-use-real.mjs
```

**Recorded result:** see §3.7 — tool loop OK, guardrail blocked `techStack`; `Elapsed: 22955ms`; exit code 1.

**Not used:** `POST /api/campaign` (Agents 1/3/5).

---

## 5. Honest limitations

| Not covered | Details |
|---|---|
| **Pipeline integration** | `route.js` still calls `researchCompany`, not `researchCompanyWithTools`. |
| **Multiple leads / batch** | Live script is 1 lead only; `Promise.all` with N leads not tested. |
| **Firecrawl live in CI** | Jest uses `mockScrapeWebsite`; Firecrawl not called in tests. |
| **Regeneration after guardrail** | When `validateResearchOutput` fails, no Claude retry — returns `{ error: true }`. |
| **Original 4 tools** | Reduced to 2 for budget; extra tools (email lookup, etc.) not implemented. |
| **Streaming** | Fixture `doStream()` throws; prod uses non-streaming `generateText`. |
| **Production-ready** | Needs: feature flag, route integration, cost metrics, retry policy, E2E test with real URL, decision on `@/` vs relative for all script-run agents. |
| **Verified live happy path** | End-to-end Claude **verified**; fully **validated** brief not — guardrail rejected `techStack`. |

---

## 6. Final budget

| Phase | Claude API | Note |
|---|---|---|
| Week 3 dev + fixture + Jest | **$0.00** | No real calls during agent implementation |
| Live test #1 (import error) | **$0.00** | Failed before Anthropic module loaded |
| Live test #2 (after import fix) | **~$0.02–0.05** *(estimate)* | 3-step tool loop, ~23s; model `claude-sonnet-4-5-20250929` |
| Jest `npm test` (full suite) | **$0.00** | |

**Exact figure from Anthropic Console:** not read from this repo — check Usage for `2026-08-28` (~1 isolated Agent 2 run).

**Budget comparison:**

| | |
|---|---|
| Planned budget | **$0.50 TOTAL** |
| Estimated Week 3 spend | **~$0.02–0.05** (1 live run) |
| Estimated remaining | **~$0.45–0.48** |

The plan ($0 dev + ~$0.03 isolated live) **was respected**; the live test did not use the full pipeline (which would have cost much more).

---

## Summary table: Before → After (Week 3)

| Capability | Before (Week 1+2) | After (Week 3) |
|---|---|---|
| **Agent 2 research** | Predetermined scrape + 1× `generateObject` | **`generateText` + 2 tools** loop + `maxSteps: 4` (alternative path) |
| **Model decision-making** | No | Yes — Claude chooses scrape/filter |
| **Testing without Claude** | Guardrails + filters | + **9 Jest tests** with fixture `LanguageModelV3` |
| **Isolated live test** | Did not exist | `scripts/test-agent2-tool-use-real.mjs` + env guard |
| **Tool use real** | Did not exist | Verified live: 3 steps, 2 tools, `output_validation` guardrail works |

---

## Week 3 file index

```
lib/agents/agent2_tools.js
lib/agents/agent2_toolFixtures.js
lib/agents/agent2_fixtureModel.js
lib/agents/agent2_researcher_toolUse.js   # ALTERNATIVE — not in route.js
lib/agents/leadFilters.js                 # relative import (node script chain)
scripts/test-agent2-tool-use-real.mjs
__tests__/agent2ToolUse.test.mjs
```

---

*This document is based on the actual implementation in the repo, `npm test` output, and the terminal log from the live test on 2026-08-28. For Weeks 1–2, see [`ENGINEERING_LOG_WEEK1_2.md`](./ENGINEERING_LOG_WEEK1_2.md).*
