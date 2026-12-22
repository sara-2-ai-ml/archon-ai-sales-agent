/**
 * Post-model output validation (deterministic, no Claude calls).
 * Runs after generateObject() with stricter rules than the AI SDK schema alone.
 */

import { z } from "zod";
import { logGuardrailBlocked } from "../logger.js";

/** Thrown when Claude output fails guardrail schema checks. */
export class OutputValidationError extends Error {
  constructor(agent, message, issues = []) {
    super(message);
    this.name = "OutputValidationError";
    this.agent = agent;
    this.issues = issues;
  }
}

const SIZE_BANDS = new Set(["1-10", "11-50", "51-200", "201-500", "500+"]);

const nonEmptyString = z
  .string({ required_error: "required", invalid_type_error: "must be a string" })
  .trim()
  .min(1, "must not be empty");

/** Count words for email body length guardrails (50–150). */
export function countWords(text) {
  if (!text || typeof text !== "string") return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Keep small model length overruns from aborting an entire campaign.
 * Validation still rejects drafts below the minimum and any other bad shape.
 */
export function normalizeEmailDraft(data, maxWords = 150) {
  if (!data || typeof data !== "object" || typeof data.body !== "string") {
    return data;
  }

  const words = data.body.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return data;

  let body = words.slice(0, maxWords).join(" ");
  if (!/[.!?]$/.test(body)) {
    body = `${body.replace(/[,;:\-–—]+$/, "")}.`;
  }

  return { ...data, body };
}

function assertValid(schema, data, { agent, label, logContext = {} }) {
  const result = schema.safeParse(data);
  if (result.success) {
    return result.data;
  }

  const detail = result.error.issues
    .map((issue) => {
      const path = issue.path.length ? issue.path.join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");

  const message = `${label} failed validation: ${detail}`;

  if (logContext.log !== false) {
    logGuardrailBlocked({
      campaignId: logContext.campaignId ?? null,
      stepTraceId: logContext.stepTraceId ?? null,
      agent: logContext.agent ?? agent,
      guardrail: "output_validation",
      action: logContext.action ?? label.toLowerCase().replace(/\s+/g, "_"),
      reason: message,
      leadId: logContext.leadId ?? null,
    });
  }

  throw new OutputValidationError(agent, message, result.error.issues);
}

// ---------------------------------------------------------------------------
// Agent 1 — lead extraction
// ---------------------------------------------------------------------------

const leadExtractionItemSchema = z.object({
  id: nonEmptyString.regex(/^lead_\d+$/, "must match lead_1, lead_2, …"),
  companyName: nonEmptyString.max(200),
  website: nonEmptyString.refine(
    (value) =>
      /^https?:\/\/.+/i.test(value) || /^[\w.-]+\.[a-z]{2,}/i.test(value),
    "must look like a URL or domain"
  ),
  email: z.string().trim().email("must be a valid email"),
  contactName: nonEmptyString.max(120),
  contactTitle: nonEmptyString.max(120),
  industry: nonEmptyString.max(100),
  size: nonEmptyString.refine(
    (value) => SIZE_BANDS.has(value),
    `must be one of: ${[...SIZE_BANDS].join(", ")}`
  ),
  location: nonEmptyString.max(120),
  techStack: z
    .array(nonEmptyString.max(80))
    .min(2, "need at least 2 technologies")
    .max(5, "at most 5 technologies"),
});

export const leadExtractionOutputSchema = z.object({
  leads: z.array(leadExtractionItemSchema).min(1, "at least one lead required"),
});

export function validateLeadExtraction(data, agent = "agent1_lead_finder", logContext = {}) {
  return assertValid(leadExtractionOutputSchema, data, {
    agent,
    label: "validate_lead_extraction",
    logContext: { ...logContext, agent: logContext.agent ?? agent, action: "validate_lead_extraction" },
  });
}

// ---------------------------------------------------------------------------
// Agent 2 — company research brief
// ---------------------------------------------------------------------------

export const researchOutputSchema = z.object({
  problem: nonEmptyString.min(10, "problem too short").max(500),
  product: nonEmptyString.min(5, "product too short").max(300),
  opportunity: nonEmptyString.min(10, "opportunity too short").max(500),
  techStack: z
    .array(nonEmptyString.max(80))
    .min(3, "need at least 3 technologies")
    .max(5, "at most 5 technologies"),
});

export function validateResearchOutput(data, agent = "agent2_researcher", logContext = {}) {
  return assertValid(researchOutputSchema, data, {
    agent,
    label: "validate_research_output",
    logContext: { ...logContext, agent: logContext.agent ?? agent, action: "validate_research_output" },
  });
}

// ---------------------------------------------------------------------------
// Agent 3 — email draft + review
// ---------------------------------------------------------------------------

export const emailDraftOutputSchema = z
  .object({
    subject: nonEmptyString.max(60, "subject must be at most 60 characters"),
    body: nonEmptyString,
  })
  .superRefine((value, ctx) => {
    const words = countWords(value.body);
    if (words < 50 || words > 150) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["body"],
        message: `word count ${words} is outside allowed range 50–150`,
      });
    }
  });

export const emailReviewOutputSchema = z
  .object({
    passed: z.boolean({ invalid_type_error: "passed must be boolean" }),
    failedCriteria: z.array(z.string()),
    feedback: z.string(),
  })
  .superRefine((value, ctx) => {
    if (!value.passed) {
      if (value.failedCriteria.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["failedCriteria"],
          message: "required when passed is false",
        });
      }
      if (!value.feedback.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["feedback"],
          message: "required when passed is false",
        });
      }
    }
  });

export function validateEmailDraft(data, agent = "agent3_email_writer", logContext = {}) {
  return assertValid(emailDraftOutputSchema, data, {
    agent,
    label: "validate_email_draft",
    logContext: { ...logContext, agent: logContext.agent ?? agent, action: "validate_email_draft" },
  });
}

export function validateEmailReview(data, agent = "agent3_email_writer", logContext = {}) {
  return assertValid(emailReviewOutputSchema, data, {
    agent,
    label: "validate_email_review",
    logContext: { ...logContext, agent: logContext.agent ?? agent, action: "validate_email_review" },
  });
}
