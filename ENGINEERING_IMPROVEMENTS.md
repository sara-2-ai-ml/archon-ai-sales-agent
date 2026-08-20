# ARCHON — Engineering Improvements Log

This document records targeted engineering fixes applied to the existing ARCHON codebase during a focused improvement session, following a systematic architecture review. It is intended as internal documentation for the team and as a reference for explaining the work in technical interviews. It supplements — and does not replace — the project README.

---

## System Design Diagram

The diagram below reflects the **actual** campaign pipeline as implemented in code. Agent 4 (Outreach) is **not** part of `POST /api/campaign`; email sending is triggered later via `PATCH /api/campaign` after human approval.

```mermaid
flowchart TD
    UI["Dashboard<br/>POST /api/campaign"] --> ROUTE["campaign/route.js<br/>maxDuration=300 🔧"]

    ROUTE --> A1["Agent 1 — Lead Finder<br/>findLeads + buildSearchQuery 🔧"]
    A1 --> DB1[("Turso: Campaign + Leads")]

    DB1 --> A2["Agent 2 — Researcher<br/>researchAllLeads (parallel) 🔧<br/>sanitizeScrapedContent 🔧"]
    A2 --> DB2[("Turso: Research")]

    DB2 --> A3["Agent 3 — Email Writer<br/>writeEmail → reviewEmail 🔧<br/>one retry → needsHumanReview"]
    A3 --> DB3[("Turso: Outreach drafts")]

    DB3 --> A5["Agent 5 — Reporter<br/>generateReport (honest metrics) 🔧<br/>generateInsights"]
    A5 --> RESP["JSON response to dashboard"]

    RESP --> HITL["Human review<br/>Emails tab badge 🔧"]
    HITL --> PATCH["PATCH /api/campaign"]
    PATCH --> A4["Agent 4 — Outreach<br/>sendEmail (Resend)"]
    A4 --> DB4[("Turso: outreach.status = sent")]

    LOG["lib/logger.js — logEvent 🔧<br/>(JSON to stdout)"] -.-> ROUTE
    LOG -.-> A1
    LOG -.-> A2
    LOG -.-> A3
    LOG -.-> A4
    LOG -.-> A5
```

### Legend — nodes touched today

| Marker | Component | What changed |
|--------|-----------|--------------|
| 🔧 | Agent 1 | Advanced filters (`companySize`, `targetRole`, `techStack`) now flow into Tavily query, Claude prompt, and post-extraction filtering |
| 🔧 | Agent 2 | Research parallelized; per-lead error isolation; prompt injection defenses (`sanitizeScrapedContent`, XML delimiters) |
| 🔧 | Agent 3 | Reflection loop (`reviewEmail`) with one retry; `needsHumanReview` flag; dashboard warning badge |
| 🔧 | Agent 5 | Removed fake `Math.random()` metrics; `trackingAvailable: false` |
| 🔧 | `campaign/route.js` | `maxDuration = 300`; filters passed to Agent 1; failed-research handling; `logContext` threaded to agents |
| 🔧 | Dashboard | Research tab error state; Emails tab `needsHumanReview` badge; reply rate shows "Not tracked yet" |
| 🔧 | `lib/logger.js` | Structured JSON logging on every agent and route boundary |

Agent 4 was not redesigned today; it only received structured logging on `sendEmail()`.

---

## Summary Table

| # | Improvement | File(s) changed | Problem it solves |
|---|-------------|-----------------|-------------------|
| 1 | Parallelized Agent 2 research | `lib/agents/agent2_researcher.js` | Sequential `for` loop made research latency scale as the **sum** of all lead scrape+Claude times |
| 2 | Per-lead error isolation in Agent 2 | `lib/agents/agent2_researcher.js`, `app/api/campaign/route.js`, `app/dashboard/page.jsx` | One failed lead rejected the entire `Promise.all` batch; dashboard crashed on failed research rows missing `techStack` |
| 3 | `maxDuration = 300` on campaign route | `app/api/campaign/route.js` | Long-running POST pipeline risked Vercel serverless timeout with no explicit limit configured |
| 4 | Reflection/self-review in Agent 3 | `lib/agents/agent3_email_writer.js`, `app/dashboard/page.jsx` | Email quality relied entirely on human review; no automated pre-check before drafts entered the approval queue |
| 5 | Prompt injection defenses in Agent 2 | `lib/agents/agent2_researcher.js` | Scraped website markdown was interpolated raw into Claude prompts with no untrusted-data handling |
| 6 | Honest metrics in Agent 5 | `lib/agents/agent5_reporter.js`, `app/dashboard/page.jsx` | `openRate` and `replyRate` were fabricated via `Math.random()`, misleading users and AI insights |
| 7 | Advanced filters functional in Agent 1 | `lib/agents/agent1_lead_finder.js`, `app/api/campaign/route.js` | `companySize`, `targetRole`, `techStack` were saved to DB but never passed to or used by lead discovery |
| 8 | Structured logging layer | `lib/logger.js`, `app/api/campaign/route.js`, all `lib/agents/*.js` | Scattered `console.log`/`console.error` with no parseable structure or consistent `campaignId` correlation |

---

## Detailed Sections

### 1. Parallelized Agent 2 research

**Problem:** `researchAllLeads()` used a sequential `for` loop with `await researchCompany(lead)` inside, so 5 leads at ~15s each meant ~75s of wall-clock time for research alone — the dominant bottleneck in the POST pipeline.

**Change:** Replaced the loop with `Promise.all(leads.map(...))`, matching the pattern already used in Agent 3's `writeAllEmails()`. All `researchCompany()` calls now run concurrently within a single campaign request.

**Result:** Research wall-clock time is approximately **max(per-lead duration)** instead of **sum(per-lead duration)**, materially reducing POST latency for multi-lead campaigns.

**Limitation:** Parallel Firecrawl and Claude calls increase burst load and 429 rate-limit risk; there is no concurrency cap (e.g. `p-limit`) or retry/backoff.

---

### 2. Per-lead error isolation in Agent 2

**Problem:** After parallelization, a single thrown error in `researchCompany()` caused `Promise.all` to reject the entire batch — one Claude 429 or Firecrawl failure killed research for all leads. The dashboard Research tab also called `r.techStack.map(...)` unconditionally, crashing when a failed research object had no `techStack` field.

**Change:**
- Wrapped each `researchCompany(lead)` call in its own `try/catch` inside `researchAllLeads()`, returning `{ leadId, companyName, error: true, message }` on failure instead of throwing.
- `route.js` splits results into `successfulResearches` vs error objects; only successes are persisted to DB and passed to Agent 3.
- Dashboard Research tab branches on `r.error` to show an error message; successful rows use `(r.techStack ?? []).map(...)`.

**Result:** Partial campaign success — 4 of 5 leads can complete research and proceed to email writing while 1 failed lead is flagged in the UI.

**Limitation:** Failed leads get no `Research` DB row and no email draft; there is no per-lead retry endpoint. Error objects in the API response are not persisted for later recovery.

---

### 3. `maxDuration = 300` on the campaign route

**Problem:** `POST /api/campaign` runs the full Agent 1–3 + Agent 5 pipeline synchronously with no `maxDuration` export. On Vercel, the default serverless timeout (10s Hobby / 60s Pro) would terminate long campaigns before completion.

**Change:** Added segment config to the route handler:

```javascript
export const maxDuration = 300;
```

**Result:** On Vercel Pro (or higher), this route can run up to 5 minutes — enough headroom for 3–10 lead campaigns with real API calls, especially after Agent 2 parallelization.

**Limitation:** This only takes effect on **Vercel Pro or above**; Hobby plan hard-caps at 10 seconds regardless of this setting. It is a timeout mitigation, not an architectural fix — the pipeline is still one blocking HTTP request.

---

### 4. Reflection/self-review step in Agent 3

**Problem:** `writeEmail()` generated a draft and immediately marked it `pending` for human review. There was no automated quality gate for factual grounding, tone, or format before the human saw the email.

**Change:**
- Added `reviewEmail(email, lead, research)` — a Claude call via `generateObject` with a Zod schema returning `{ passed, failedCriteria, feedback }`.
- Added `writeEmailWithReview()` orchestration: write → review → if fail, rewrite once with `feedback` injected into the prompt → review again.
- If still failing after one retry: return email with `needsHumanReview: true` (no third attempt, to cap cost/latency).
- Dashboard Emails tab shows an amber **"⚠️ Needs extra review"** badge when `needsHumanReview` is set.

**Result:** Most emails get an automated quality pass before human review; emails that fail twice are visually flagged for extra scrutiny instead of silently entering the approval queue.

**Limitation:** Adds 1–2 extra Claude calls per lead (~2×–4× Agent 3 API cost). The reviewer is itself an LLM — not deterministic. Dashboard "Regenerate" button still uses client-side string mutation, not Agent 3.

---

### 5. Prompt injection defenses in Agent 2

**Problem:** Firecrawl-scraped markdown was interpolated directly into the Claude prompt between `--- SCRAPED WEBSITE CONTENT ---` markers with no sanitization. A malicious website could embed instruction overrides (e.g. "ignore previous instructions") that the model might follow.

**Change:** Two layers:
1. **Delimiter hardening:** Scraped content wrapped in `<scraped_website_content>` XML-style tags; explicit untrusted-data instruction in both the `system` prompt (`RESEARCH_SYSTEM_PROMPT`) and the user prompt (`UNTRUSTED_CONTENT_INSTRUCTION`) before the tags.
2. **Basic sanitization:** `sanitizeScrapedContent()` strips whole lines matching known injection patterns (case-insensitive), including fake closing delimiter tags.

**Result:** Reduces the attack surface for obvious prompt-injection attempts from scraped content; makes the trust boundary explicit to the model.

**Limitation:** Not bulletproof — obfuscated, multilingual, or naturally worded jailbreaks embedded in marketing copy can still influence the model. Does not address SSRF from scraping attacker-controlled URLs or data exfiltration to Anthropic.

---

### 6. Honest metrics in Agent 5

**Problem:** `generateReport()` set `openRate` and `replyRate` using `Math.floor(Math.random() * ...)`, producing plausible-looking but entirely fabricated percentages. These were persisted to the DB, shown in the dashboard, and fed into Claude insights.

**Change:**
- `openRate` and `replyRate` now return `null`.
- Added `trackingAvailable: false` to the report object.
- Dashboard stats row shows **"Not tracked yet"** instead of a percentage when `trackingAvailable` is false.
- `generateInsights()` prompt updated to tell Claude that open/reply rates are not tracked.

**Result:** The UI and AI insights no longer present fake engagement data as real metrics.

**Limitation:** No real tracking exists yet — Resend webhooks, open pixels, or reply detection are still unimplemented. When tracking is added, callers must set `trackingAvailable: true` and populate the rate fields.

---

### 7. Advanced filters functional in Agent 1

**Problem:** The dashboard collected `companySize`, `targetRole`, and `techStack`, and `route.js` persisted them on the `Campaign` row, but `findLeads(query, count)` never received them — lead search had no awareness of user-specified filters.

**Change:**
- `findLeads(query, count, filters, logContext)` accepts a filters object.
- `buildSearchQuery()` appends filter terms to the Tavily search string.
- `buildFilterCriteriaBlock()` adds explicit match criteria to the Claude extraction prompt.
- Claude extracts `contactTitle` and `techStack` per lead (in-memory only; stripped by `toLeadRecord()` before return).
- `applyLeadFilters()` + `leadMatchesFilters()` post-filter extracted leads by size band, role title, and tech stack.
- `route.js` passes filters from the POST body into `findLeads()`.

**Result:** Advanced filter inputs now influence lead discovery end-to-end instead of being dead metadata in the database.

**Limitation:** Tavily snippets rarely contain explicit employee counts, job titles, or tech stacks — filtering relies heavily on Claude inference from incomplete search results and may exclude valid companies or accept imperfect matches.

---

### 8. Structured logging layer

**Problem:** Logging was ad hoc emoji-prefixed `console.log`/`console.error` calls with no consistent fields, no `campaignId` correlation, and no machine-parseable format — impossible to query or analyze in Vercel logs systematically.

**Change:**
- Created `lib/logger.js` with `logEvent(event)` (single-line JSON to stdout) and `logError(event, error)` helper.
- Every agent logs `started` / `completed` (with `durationMs`) / `error` / `fallback` events.
- `route.js` logs campaign start/end and wraps Prisma failures; passes `{ campaignId }` as `logContext` into all agent calls.
- Agent 4 `sendEmail()` receives `campaignId` from PATCH handlers.

**Result:** Vercel logs are now grep/JSON-parse friendly. A single `campaignId` can trace the full pipeline across agents.

**Limitation:** Stdout-only — no query UI, alerting, cross-request aggregation, or durable storage beyond Vercel's log retention. Not a substitute for Datadog, LangSmith, or a log warehouse.

---

## Known Limitations

### a) Limitations of today's changes

1. **Parallel Agent 2:** No concurrency cap; burst parallel calls increase Firecrawl/Anthropic 429 risk with no retry/backoff.
2. **Per-lead error isolation:** Failed leads are flagged but not retriable; no persisted error state for recovery.
3. **maxDuration:** Only effective on Vercel Pro+; Hobby still hard-caps at 10s. Pipeline remains one blocking HTTP request.
4. **Agent 3 reflection:** Extra Claude cost/latency per lead; LLM reviewer is non-deterministic; client-side "Regenerate" still bypasses Agent 3.
5. **Prompt injection defenses:** Pattern filtering catches obvious attempts only; sophisticated jailbreaks and SSRF remain possible.
6. **Honest metrics:** No tracking infrastructure yet — UI correctly shows "not tracked" but provides no engagement data.
7. **Advanced filters:** Imperfect matching due to sparse Tavily data; inference-heavy filtering may drop good leads.
8. **Structured logging:** JSON to stdout only; no dashboards, alerts, or long-term log storage.

### b) Still unresolved from the original architecture review

The following issues were identified in the architecture review but **not addressed** in this session:

| Issue | Status |
|-------|--------|
| No authentication / authorization on any API route | Open |
| No job queue or async worker architecture (`maxDuration` is partial mitigation only) | Open |
| No rate limiting on `POST /api/campaign` (API cost abuse vector) | Open |
| Agent 4 hardcoded test recipient (`saraperplexity12@gmail.com`) — emails do not reach leads | Open |
| No retry/backoff on external API calls (Tavily, Firecrawl, Claude, Resend) | Open |
| SQLite/Turso single-writer contention under concurrent campaigns | Open |
| No multi-tenancy / per-user campaign isolation | Open |
| No transactional pipeline — partial DB writes on mid-pipeline failure | Open |
| No full observability platform (today's logging is structured but stdout-only) | Open |
| Fake dashboard progress bar (5s interval timer unrelated to actual agent progress) | Open |
| `RESEND_FROM_EMAIL` env var documented but unused | Open |
| Apollo/Gemini keys documented but not implemented | Open |

---

*Document generated: August 2026 — reflects changes made in a single focused engineering session.*
