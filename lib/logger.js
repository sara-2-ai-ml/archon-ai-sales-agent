/**
 * Minimal structured logger — single-line JSON to stdout for Vercel/log parsers.
 * Extended with per-step trace IDs (2a observability).
 * Local dev also appends to .logs/traces.jsonl for the 2c timeline CLI.
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";

const TRACE_LOG_PATH = process.env.ARCHON_TRACE_LOG ?? ".logs/traces.jsonl";

function persistTraceLine(jsonLine) {
  if (process.env.VERCEL) return;
  try {
    const filePath = path.resolve(
      /* turbopackIgnore: true */ process.cwd(),
      TRACE_LOG_PATH
    );
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${jsonLine}\n`, "utf8");
  } catch {
    // Read-only or serverless FS — stdout remains the source of truth.
  }
}

/** New UUID for one logical pipeline step (agent call, tool call, guardrail decision). */
export function createStepTraceId() {
  return crypto.randomUUID();
}

/**
 * @param {object} event
 * @param {string} [event.timestamp]
 * @param {string|null} [event.campaignId]
 * @param {string|null} [event.stepTraceId]
 * @param {string} event.agent
 * @param {string|null} [event.action]
 * @param {string|null} [event.leadId]
 * @param {string} event.status
 * @param {number|null} [event.durationMs]
 * @param {string|null} [event.event]
 * @param {string|null} [event.guardrail]
 * @param {string|null} [event.reason]
 * @param {string|null} [event.errorType]
 * @param {string|null} [event.message]
 */
export function logEvent(event) {
  const payload = {
    timestamp: event.timestamp ?? new Date().toISOString(),
    event: event.event ?? null,
    campaignId: event.campaignId ?? null,
    stepTraceId: event.stepTraceId ?? null,
    agent: event.agent,
    guardrail: event.guardrail ?? null,
    action: event.action ?? null,
    leadId: event.leadId ?? null,
    status: event.status,
    durationMs: event.durationMs ?? null,
    reason: event.reason ?? null,
    errorType: event.errorType ?? null,
    message: event.message ?? null,
  };

  const jsonLine = JSON.stringify(payload);
  console.log(jsonLine);
  persistTraceLine(jsonLine);
}

export function logError(event, error) {
  logEvent({
    ...event,
    status: "error",
    errorType: error?.name ?? "Error",
    message: error?.message ?? String(error),
  });
}

/**
 * One-shot log for a single step event (fallback, filtered, blocked).
 * Creates a new stepTraceId unless one is provided.
 */
export function logStepEvent(event) {
  logEvent({
    stepTraceId: event.stepTraceId ?? createStepTraceId(),
    ...event,
  });
}

/**
 * Explicit guardrail decision log (1a output validation, 1b send approval, 1c sanitizer).
 * Uses the parent step's stepTraceId when provided so blocks tie to the active pipeline step.
 */
export function logGuardrailBlocked({
  campaignId = null,
  stepTraceId = null,
  agent,
  guardrail,
  action,
  reason,
  leadId = null,
  status = "blocked",
}) {
  logEvent({
    event: "guardrail_blocked",
    campaignId,
    stepTraceId: stepTraceId ?? createStepTraceId(),
    agent,
    guardrail,
    action,
    leadId,
    status,
    durationMs: null,
    reason,
    message: reason,
  });
}

/**
 * Wraps an async step: logs started → runs fn → logs completed (or error + rethrow).
 * Returns the same stepTraceId for started/completed pair.
 */
export async function withStepTrace(context, fn) {
  const stepTraceId = createStepTraceId();
  const start = Date.now();
  const base = {
    campaignId: context.campaignId ?? null,
    stepTraceId,
    agent: context.agent,
    action: context.action,
    leadId: context.leadId ?? null,
  };

  logEvent({
    ...base,
    status: "started",
    message: context.message ?? null,
  });

  try {
    const result = await fn(stepTraceId);
    const completedMessage =
      typeof context.completedMessage === "function"
        ? context.completedMessage(result)
        : context.completedMessage ?? null;

    logEvent({
      ...base,
      status: "completed",
      durationMs: Date.now() - start,
      message: completedMessage,
    });

    return result;
  } catch (error) {
    logError({ ...base, durationMs: Date.now() - start }, error);
    throw error;
  }
}
