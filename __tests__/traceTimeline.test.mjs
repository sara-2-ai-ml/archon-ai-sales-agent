import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, expect, afterEach } from "@jest/globals";
import {
  buildCampaignTraceReport,
  buildTimeline,
  filterByCampaignId,
  formatTimeline,
  parseTraceText,
  summarizeTimeline,
} from "@/lib/traceTimeline.js";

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

describe("traceTimeline", () => {
  let tempDir;

  afterEach(() => {
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it("parses and filters JSONL events by campaignId", () => {
    const parsed = parseTraceText(
      sampleEvents.map((event) => JSON.stringify(event)).join("\n")
    );
    expect(parsed).toHaveLength(sampleEvents.length);

    const filtered = filterByCampaignId(parsed, CAMPAIGN_ID);
    expect(filtered).toHaveLength(8);
  });

  it("builds a chronological merged timeline", () => {
    const filtered = filterByCampaignId(sampleEvents, CAMPAIGN_ID);
    const timeline = buildTimeline(filtered);

    expect(timeline.some((row) => row.kind === "step" && row.ended?.status === "completed")).toBe(
      true
    );
    expect(timeline.filter((row) => row.kind === "guardrail")).toHaveLength(2);

    const times = timeline.map((row) => new Date(row.sortTime).getTime());
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
  });

  it("summarizes guardrail blocks and duration", () => {
    const filtered = filterByCampaignId(sampleEvents, CAMPAIGN_ID);
    const timeline = buildTimeline(filtered);
    const summary = summarizeTimeline(filtered, timeline);

    expect(summary.guardrailBlocks).toBe(2);
    expect(summary.completedSteps).toBeGreaterThanOrEqual(2);
    expect(summary.totalDurationMs).toBe(5000);
  });

  it("formats a human-readable timeline", () => {
    const filtered = filterByCampaignId(sampleEvents, CAMPAIGN_ID);
    const text = formatTimeline(filtered, {
      campaignId: CAMPAIGN_ID,
      query: "SaaS startups",
      status: "completed",
    });

    expect(text).toContain(CAMPAIGN_ID);
    expect(text).toContain("SaaS startups");
    expect(text).toContain("Agent 1 · Lead Finder");
    expect(text).toContain("GUARDRAIL BLOCKED");
    expect(text).toContain("Campaign completed with 3 leads");
    expect(text).not.toContain('"stepTraceId"');
  });

  it("builds a report from a trace file", () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-trace-"));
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

    expect(report.events).toHaveLength(8);
    expect(report.text.length).toBeGreaterThan(200);
    expect(report.text).not.toContain("Should not appear");
  });

  it("shows helpful empty-state guidance", () => {
    const empty = formatTimeline([], { campaignId: "missing_id" });
    expect(empty).toContain(".logs/");
    expect(empty).toContain("traces.jsonl");
  });
});
