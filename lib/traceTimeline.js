/**
 * Parse structured trace logs and render a human-readable campaign timeline (2c).
 */

import fs from "fs";
import path from "path";

export const DEFAULT_TRACE_LOG_PATH =
  process.env.ARCHON_TRACE_LOG ?? ".logs/traces.jsonl";

const STATUS_ICON = {
  completed: "✓",
  started: "▶",
  error: "✗",
  blocked: "⛔",
  fallback: "↩",
  retry: "↻",
  filtered: "⊘",
};

/**
 * @param {string} line
 * @returns {object|null}
 */
export function parseTraceLine(line) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;

  try {
    const event = JSON.parse(trimmed);
    if (!event || typeof event !== "object" || !event.agent || !event.status) {
      return null;
    }
    return event;
  } catch {
    return null;
  }
}

/**
 * @param {string} text
 * @returns {object[]}
 */
export function parseTraceText(text) {
  return text
    .split(/\r?\n/)
    .map(parseTraceLine)
    .filter(Boolean);
}

/**
 * @param {string} filePath
 * @returns {object[]}
 */
export function readTraceFile(filePath = DEFAULT_TRACE_LOG_PATH) {
  // Trace files are a local-development feature. Vercel logs go to stdout,
  // and its read-only serverless bundle must not trace the whole repository.
  if (process.env.VERCEL) return [];
  const resolved = path.resolve(
    /* turbopackIgnore: true */ process.cwd(),
    filePath
  );
  if (!fs.existsSync(resolved)) {
    return [];
  }
  return parseTraceText(fs.readFileSync(resolved, "utf8"));
}

/**
 * @param {object[]} events
 * @param {string} campaignId
 * @returns {object[]}
 */
export function filterByCampaignId(events, campaignId) {
  return events.filter((event) => event.campaignId === campaignId);
}

function formatClock(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso ?? "—";

  const pad = (n, len = 2) => String(n).padStart(len, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

function formatDuration(ms) {
  if (ms == null || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatAgent(agent) {
  const labels = {
    campaign_route: "Route · Campaign",
    agent1_lead_finder: "Agent 1 · Lead Finder",
    agent2_researcher: "Agent 2 · Researcher",
    agent3_email_writer: "Agent 3 · Email Writer",
    agent4_outreach: "Agent 4 · Outreach",
    agent5_reporter: "Agent 5 · Reporter",
  };
  return labels[agent] ?? agent;
}

function shortId(id) {
  if (!id) return "—";
  return id.length > 12 ? `${id.slice(0, 8)}…` : id;
}

/**
 * Merge started/completed pairs and standalone events into timeline rows.
 * @param {object[]} events
 * @returns {object[]}
 */
export function buildTimeline(events) {
  const sorted = [...events].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  const groups = new Map();
  const standalone = [];

  for (const event of sorted) {
    if (event.event === "guardrail_blocked") {
      standalone.push({
        kind: "guardrail",
        sortTime: event.timestamp,
        event,
      });
      continue;
    }

    if (!event.stepTraceId) {
      standalone.push({
        kind: "single",
        sortTime: event.timestamp,
        event,
      });
      continue;
    }

    if (!groups.has(event.stepTraceId)) {
      groups.set(event.stepTraceId, {
        traceId: event.stepTraceId,
        started: null,
        ended: null,
        oneShots: [],
      });
    }

    const group = groups.get(event.stepTraceId);

    if (event.status === "started") {
      group.started = event;
    } else if (event.status === "completed" || event.status === "error") {
      group.ended = event;
    } else {
      group.oneShots.push(event);
    }
  }

  const steps = [];

  for (const group of groups.values()) {
    if (group.started) {
      steps.push({
        kind: "step",
        sortTime: group.started.timestamp,
        traceId: group.traceId,
        agent: group.started.agent,
        action: group.started.action,
        leadId: group.started.leadId ?? group.ended?.leadId ?? null,
        started: group.started,
        ended: group.ended,
      });
    }

    for (const event of group.oneShots) {
      standalone.push({
        kind: "single",
        sortTime: event.timestamp,
        event,
      });
    }
  }

  return [...steps, ...standalone].sort(
    (a, b) => new Date(a.sortTime).getTime() - new Date(b.sortTime).getTime()
  );
}

/**
 * @param {object[]} events
 * @returns {object}
 */
export function summarizeTimeline(events, timeline) {
  const timestamps = events
    .map((e) => new Date(e.timestamp).getTime())
    .filter((t) => !Number.isNaN(t));

  const guardrailBlocks = events.filter((e) => e.event === "guardrail_blocked").length;
  const errors = events.filter((e) => e.status === "error").length;
  const completedSteps = timeline.filter(
    (row) => row.kind === "step" && row.ended?.status === "completed"
  ).length;

  return {
    eventCount: events.length,
    stepCount: timeline.filter((row) => row.kind === "step").length,
    completedSteps,
    guardrailBlocks,
    errors,
    startedAt: timestamps.length ? new Date(Math.min(...timestamps)).toISOString() : null,
    endedAt: timestamps.length ? new Date(Math.max(...timestamps)).toISOString() : null,
    totalDurationMs:
      timestamps.length >= 2
        ? Math.max(...timestamps) - Math.min(...timestamps)
        : null,
  };
}

/**
 * @param {object[]} events
 * @param {object} [meta]
 * @param {string} [meta.campaignId]
 * @param {string|null} [meta.query]
 * @param {string|null} [meta.status]
 * @returns {string}
 */
export function formatTimeline(events, meta = {}) {
  if (events.length === 0) {
    return [
      "══════════════════════════════════════════════════════════════",
      "  CAMPAIGN TRACE — no events found",
      meta.campaignId ? `  ID: ${meta.campaignId}` : "",
      "",
      "  Run a campaign locally (npm run dev) so traces append to:",
      `  ${DEFAULT_TRACE_LOG_PATH}`,
      "",
      "  Or pipe JSONL logs:",
      "  type .logs\\traces.jsonl | node scripts/show-campaign-trace.mjs <id> --stdin",
      "══════════════════════════════════════════════════════════════",
    ]
      .filter(Boolean)
      .join("\n");
  }

  const timeline = buildTimeline(events);
  const summary = summarizeTimeline(events, timeline);
  const lines = [];

  lines.push("══════════════════════════════════════════════════════════════");
  lines.push("  CAMPAIGN TRACE");
  if (meta.campaignId) lines.push(`  ID:     ${meta.campaignId}`);
  if (meta.query) lines.push(`  Query:  ${meta.query}`);
  if (meta.status) lines.push(`  Status: ${meta.status}`);

  if (summary.startedAt && summary.endedAt) {
    lines.push(
      `  Window: ${formatClock(summary.startedAt)} → ${formatClock(summary.endedAt)} (${formatDuration(summary.totalDurationMs)} total)`
    );
  }

  lines.push(
    `  Events: ${summary.eventCount} raw · ${summary.stepCount} steps · ${summary.guardrailBlocks} guardrail block(s) · ${summary.errors} error(s)`
  );
  lines.push("══════════════════════════════════════════════════════════════");
  lines.push("");

  timeline.forEach((row, index) => {
    const n = String(index + 1).padStart(3, " ");

    if (row.kind === "step") {
      const status = row.ended?.status ?? "started";
      const icon = STATUS_ICON[status] ?? "•";
      const duration = formatDuration(row.ended?.durationMs);
      const agent = formatAgent(row.agent);
      const action = row.action ?? "—";

      lines.push(
        `${n}. [${formatClock(row.sortTime)}] ${icon} ${agent} › ${action}  (${duration})`
      );

      if (row.started?.message) {
        lines.push(`      ${row.started.message}`);
      }

      if (row.ended?.message && row.ended.message !== row.started?.message) {
        lines.push(`      → ${row.ended.message}`);
      }

      if (row.ended?.status === "error" && row.ended.errorType) {
        lines.push(`      ✗ ${row.ended.errorType}: ${row.ended.message ?? "failed"}`);
      }

      if (row.leadId) {
        lines.push(`      lead: ${row.leadId} · trace: ${shortId(row.traceId)}`);
      } else {
        lines.push(`      trace: ${shortId(row.traceId)}`);
      }
    } else if (row.kind === "guardrail") {
      const event = row.event;
      lines.push(
        `${n}. [${formatClock(row.sortTime)}] ⛔ GUARDRAIL BLOCKED › ${event.guardrail} › ${event.action}`
      );
      lines.push(`      ${event.reason ?? event.message ?? "blocked"}`);
      const extras = [
        event.leadId ? `lead: ${event.leadId}` : null,
        `trace: ${shortId(event.stepTraceId)}`,
      ].filter(Boolean);
      lines.push(`      (${extras.join(" · ")})`);
    } else {
      const event = row.event;
      const icon = STATUS_ICON[event.status] ?? "•";
      lines.push(
        `${n}. [${formatClock(row.sortTime)}] ${icon} ${formatAgent(event.agent)} › ${event.action ?? event.status}`
      );
      if (event.message) {
        lines.push(`      ${event.message}`);
      }
      if (event.stepTraceId) {
        lines.push(`      trace: ${shortId(event.stepTraceId)}`);
      }
    }

    lines.push("");
  });

  return lines.join("\n").trimEnd();
}

/**
 * @param {string} campaignId
 * @param {object} [options]
 * @param {string} [options.filePath]
 * @param {string} [options.text]
 * @param {object|null} [options.meta]
 * @returns {{ events: object[], timeline: object[], summary: object, text: string }}
 */
export function buildCampaignTraceReport(campaignId, options = {}) {
  const events = options.text
    ? filterByCampaignId(parseTraceText(options.text), campaignId)
    : filterByCampaignId(readTraceFile(options.filePath), campaignId);

  const timeline = buildTimeline(events);
  const summary = summarizeTimeline(events, timeline);

  return {
    campaignId,
    events,
    timeline,
    summary,
    text: formatTimeline(events, {
      campaignId,
      query: options.meta?.query ?? null,
      status: options.meta?.status ?? null,
    }),
  };
}
