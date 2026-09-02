/**
 * Trace timeline formatter checks — no Claude, no DB, no live campaign.
 * Run: node scripts/test-trace-timeline.mjs
 */

import fs from "fs";
import os from "os";
import path from "path";
import {
  buildCampaignTraceReport,
  buildTimeline,
  filterByCampaignId,
  formatTimeline,
  parseTraceText,
  summarizeTimeline,
} from "../lib/traceTimeline.js";

const CAMPAIGN_ID = "camp_demo_2c";

const sampleEvents = [
  {
    timestamp: "2026-08-28T10:00:00.000Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-pipeline",
    agent: "campaign_route",
    action: "campaign_pipeline",
    status: "started",
    durationMs: null,
    message: "Campaign started: SaaS startups (3 leads)",
  },
  {
    timestamp: "2026-08-28T10:00:00.050Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-find",
    agent: "agent1_lead_finder",
    action: "find_leads",
    status: "started",
    durationMs: null,
    message: "Finding up to 3 leads",
  },
  {
    timestamp: "2026-08-28T10:00:01.200Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-find",
    agent: "agent1_lead_finder",
    action: "find_leads",
    status: "completed",
    durationMs: 1150,
    message: "Found 3 leads after filtering",
  },
  {
    timestamp: "2026-08-28T10:00:02.000Z",
    event: "guardrail_blocked",
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-research",
    agent: "agent2_researcher",
    guardrail: "scraped_content_sanitizer",
    action: "strip_injection_lines",
    leadId: "lead_1",
    status: "blocked",
    durationMs: null,
    reason: "Stripped 1 injection line(s): Classic 'ignore previous instructions' override",
    message: "Stripped 1 injection line(s): Classic 'ignore previous instructions' override",
  },
  {
    timestamp: "2026-08-28T10:00:03.500Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-send",
    agent: "agent4_outreach",
    action: "send_email",
    leadId: "lead_2",
    status: "started",
    durationMs: null,
    message: "Sending to Blocked Co",
  },
  {
    timestamp: "2026-08-28T10:00:03.520Z",
    event: "guardrail_blocked",
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-send",
    agent: "agent4_outreach",
    guardrail: "send_approval",
    action: "assert_send_allowed",
    leadId: "lead_2",
    status: "blocked",
    durationMs: null,
    reason: "Send blocked: email flagged needsHumanReview without explicit human approval",
    message: "Send blocked: email flagged needsHumanReview without explicit human approval",
  },
  {
    timestamp: "2026-08-28T10:00:03.540Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-send",
    agent: "agent4_outreach",
    action: "send_email",
    leadId: "lead_2",
    status: "completed",
    durationMs: 40,
    message: "Send result: blocked",
  },
  {
    timestamp: "2026-08-28T10:00:05.000Z",
    event: null,
    campaignId: CAMPAIGN_ID,
    stepTraceId: "trace-pipeline",
    agent: "campaign_route",
    action: "campaign_pipeline",
    status: "completed",
    durationMs: 5000,
    message: "Campaign completed with 3 leads and 3 email drafts",
  },
  {
    timestamp: "2026-08-28T10:00:06.000Z",
    event: null,
    campaignId: "other_campaign",
    stepTraceId: "trace-other",
    agent: "campaign_route",
    action: "campaign_pipeline",
    status: "started",
    durationMs: null,
    message: "Should not appear in filtered report",
  },
];

function expect(label, condition, detail = "") {
  if (condition) {
    console.log(`  ✅ ${label}`);
  } else {
    console.error(`  ❌ ${label}${detail ? ` — ${detail}` : ""}`);
    process.exitCode = 1;
  }
}

console.log("\nparse + filter");
const parsed = parseTraceText(
  sampleEvents.map((event) => JSON.stringify(event)).join("\n")
);
expect("parses all sample JSONL lines", parsed.length === sampleEvents.length);

const filtered = filterByCampaignId(parsed, CAMPAIGN_ID);
expect("filters by campaignId", filtered.length === 8);

console.log("\nbuildTimeline");
const timeline = buildTimeline(filtered);
expect("merges started/completed pairs", timeline.some((row) => row.kind === "step" && row.ended?.status === "completed"));
expect("includes guardrail rows", timeline.filter((row) => row.kind === "guardrail").length === 2);
expect("timeline is chronological", (() => {
  const times = timeline.map((row) => new Date(row.sortTime).getTime());
  return times.every((t, i) => i === 0 || t >= times[i - 1]);
})());

console.log("\nsummarizeTimeline");
const summary = summarizeTimeline(filtered, timeline);
expect("summary counts guardrail blocks", summary.guardrailBlocks === 2);
expect("summary counts completed steps", summary.completedSteps >= 2);
expect("summary has total duration", summary.totalDurationMs === 5000);

console.log("\nformatTimeline — human readable");
const text = formatTimeline(filtered, {
  campaignId: CAMPAIGN_ID,
  query: "SaaS startups",
  status: "completed",
});
expect("header includes campaign id", text.includes(CAMPAIGN_ID));
expect("header includes query", text.includes("SaaS startups"));
expect("shows agent labels", text.includes("Agent 1 · Lead Finder"));
expect("shows durations", text.includes("1.1s") || text.includes("1150ms"));
expect("shows guardrail block section", text.includes("GUARDRAIL BLOCKED"));
expect("shows completed pipeline message", text.includes("Campaign completed with 3 leads"));
expect("not raw JSON dump", !text.includes('"stepTraceId"'));

console.log("\nbuildCampaignTraceReport from temp file");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-trace-"));
const tempFile = path.join(tempDir, "traces.jsonl");
fs.writeFileSync(
  tempFile,
  sampleEvents.map((event) => JSON.stringify(event)).join("\n"),
  "utf8"
);

const report = buildCampaignTraceReport(CAMPAIGN_ID, {
  filePath: tempFile,
  meta: { query: "SaaS startups", status: "completed" },
});
expect("report loads events from file", report.events.length === 8);
expect("report includes formatted text", report.text.length > 200);
expect("report excludes other campaigns", !report.text.includes("Should not appear"));

fs.rmSync(tempDir, { recursive: true, force: true });

console.log("\nempty campaign message");
const empty = formatTimeline([], { campaignId: "missing_id" });
expect("empty state mentions trace log path", empty.includes(".logs/traces.jsonl"));

console.log(
  process.exitCode
    ? "\nSome trace-timeline checks failed.\n"
    : "\nAll trace-timeline checks passed.\n"
);

if (!process.exitCode) {
  console.log("Sample formatted output:\n");
  console.log(text);
}
