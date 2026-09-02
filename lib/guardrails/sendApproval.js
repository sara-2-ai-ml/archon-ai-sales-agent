/**
 * Hard rule: flagged emails cannot be sent without explicit human approval.
 * Deterministic — no Claude calls.
 */

import { logGuardrailBlocked } from "../logger.js";

export class SendBlockedError extends Error {
  constructor(message = "blocked, pending human approval") {
    super(message);
    this.name = "SendBlockedError";
  }
}

/** reviewStatus values that count as explicit human approval at send time. */
const EXPLICIT_APPROVAL_STATUSES = new Set(["approved"]);

/**
 * Final gate before Resend (or demo send). Throws SendBlockedError when blocked.
 *
 * @param {object} email
 * @param {boolean} [email.needsHumanReview]
 * @param {boolean} [email.humanApproved] — set true by PATCH when user clicks Approve
 * @param {string} [email.reviewStatus] — from Outreach row when loaded from DB
 */
export function assertSendAllowed(email, logContext = {}) {
  if (email.needsHumanReview !== true) {
    return;
  }

  const hasExplicitApproval =
    email.humanApproved === true ||
    EXPLICIT_APPROVAL_STATUSES.has(email.reviewStatus);

  if (!hasExplicitApproval) {
    const reason =
      "Send blocked: email flagged needsHumanReview without explicit human approval";

    if (logContext.log !== false) {
      logGuardrailBlocked({
        campaignId: logContext.campaignId ?? null,
        stepTraceId: logContext.stepTraceId ?? null,
        agent: logContext.agent ?? "agent4_outreach",
        guardrail: "send_approval",
        action: "assert_send_allowed",
        reason,
        leadId: logContext.leadId ?? email.leadId ?? null,
      });
    }

    throw new SendBlockedError(reason);
  }
}

/**
 * Non-throwing check — useful for tests and UI hints.
 */
export function checkSendAllowed(email) {
  try {
    assertSendAllowed(email);
    return { allowed: true, reason: null };
  } catch (err) {
    if (err instanceof SendBlockedError) {
      return { allowed: false, reason: err.message };
    }
    throw err;
  }
}
