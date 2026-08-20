/**
 * Minimal structured logger — single-line JSON to stdout for Vercel/log parsers.
 *
 * @param {object} event
 * @param {string} [event.timestamp]
 * @param {string|null} [event.campaignId]
 * @param {string} event.agent
 * @param {string|null} [event.leadId]
 * @param {string} event.status
 * @param {number|null} [event.durationMs]
 * @param {string|null} [event.errorType]
 * @param {string|null} [event.message]
 */
export function logEvent(event) {
  const payload = {
    timestamp: event.timestamp ?? new Date().toISOString(),
    campaignId: event.campaignId ?? null,
    agent: event.agent,
    leadId: event.leadId ?? null,
    status: event.status,
    durationMs: event.durationMs ?? null,
    errorType: event.errorType ?? null,
    message: event.message ?? null,
  };

  console.log(JSON.stringify(payload));
}

export function logError(event, error) {
  logEvent({
    ...event,
    status: "error",
    errorType: error?.name ?? "Error",
    message: error?.message ?? String(error),
  });
}
