// ============================================
// AGENT 3 - EMAIL WRITER
// ============================================

import { generateObjectWithSchemaRetry } from "@/lib/generateObjectWithRetry";
import { createAnthropicModel } from "@/lib/anthropicModel";
import { z } from "zod";
import { withStepTrace, logStepEvent } from "@/lib/logger";
import {
  normalizeEmailDraft,
  validateEmailDraft,
  validateEmailReview,
} from "@/lib/guardrails/outputValidation";

const AGENT = "agent3_email_writer";

const reviewSchema = z.object({
  passed: z.boolean(),
  failedCriteria: z.array(z.string()),
  feedback: z.string(),
});

export async function writeEmail(lead, research, feedback, logContext = {}) {
  const result = await generateObjectWithSchemaRetry({
    model: createAnthropicModel(),
    schema: z.object({
      subject: z.string(),
      body: z.string(),
    }),
    prompt: `
      Write a cold outreach email on behalf of our AI Sales Outreach Agent product.

      Recipient company: ${lead.companyName}
      Contact person: ${lead.contactName}
      Their product: ${research.product}
      Their pain point: ${research.problem}
      Why we can help: ${research.opportunity}

      Rules:
      - Subject line: max 8 words, specific and curiosity-driven
      - Body: target 90-130 words; never exceed 150 words
      - Open with one specific, genuine observation about their company
      - Briefly pitch the AI Sales Agent (saves 7+ hours/day on lead gen & emails)
      - End with a soft CTA for a 15-minute discovery call
      - Tone: human, warm, direct — NOT robotic or salesy
      - Language: English only
      - Do NOT use placeholders like [Your Name]
      - Only reference facts from the research fields above — do not invent company details
      ${
        feedback
          ? `
      REVISION REQUEST — fix these issues from the quality review:
      ${feedback}
    `
          : ""
      }
    `,
  });

  const normalizedDraft = normalizeEmailDraft(result.object);
  if (normalizedDraft.body !== result.object.body) {
    logStepEvent({
      campaignId: logContext.campaignId ?? null,
      stepTraceId: logContext.stepTraceId ?? null,
      agent: AGENT,
      action: "normalize_email_length",
      leadId: logContext.leadId ?? lead.id,
      status: "fallback",
      message: "Email body exceeded 150 words and was trimmed safely",
    });
  }
  const validated = validateEmailDraft(normalizedDraft, AGENT, logContext);

  const followUpDate = new Date();
  followUpDate.setDate(followUpDate.getDate() + 3);

  return {
    leadId: lead.id,
    companyName: lead.companyName,
    to: lead.email,
    subject: validated.subject,
    body: validated.body,
    followUpDate: followUpDate.toISOString(),
  };
}

export async function reviewEmail(email, lead, research, logContext = {}) {
  const result = await generateObjectWithSchemaRetry({
    model: createAnthropicModel(),
    schema: reviewSchema,
    prompt: `
      You are a cold email quality reviewer. Evaluate this outreach email against the research brief.

      RESEARCH (only facts the email may reference):
      - Company: ${lead.companyName}
      - Product: ${research.product}
      - Pain point: ${research.problem}
      - Opportunity: ${research.opportunity}

      EMAIL TO REVIEW:
      Subject: ${email.subject}
      Body:
      ${email.body}

      Evaluate against these 3 criteria:

      1. FACTUAL GROUNDING — Does the email only reference facts present in the research object?
         Flag if it invents details, metrics, products, or claims not supported by the research.

      2. NATURAL TONE — Does it read like a human wrote it, not a generic template?
         Flag placeholder-sounding phrases, robotic sales language, or obviously templated structure.

      3. LENGTH/FORMAT — Is the body roughly 50-150 words and the subject line under 60 characters?

      Set passed to true only if ALL three criteria pass.
      If passed is false, list the failed criteria names in failedCriteria
      (use exactly: "Factual grounding", "Natural tone", or "Length/format")
      and provide concise, actionable feedback for a rewrite.
    `,
  });

  return validateEmailReview(result.object, AGENT, logContext);
}

async function writeEmailWithReview(lead, research, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "write_email_lead",
      leadId: lead.id,
      message: `Writing email for ${lead.companyName}`,
      completedMessage: (result) =>
        result.needsHumanReview
          ? `Email flagged needsHumanReview for ${lead.companyName}`
          : `Email written for ${lead.companyName}`,
    },
    async () => {
      let email = await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "claude_email_write",
          leadId: lead.id,
          message: `Claude draft for ${lead.companyName}`,
        },
        (stepTraceId) =>
          writeEmail(lead, research, null, {
            campaignId,
            stepTraceId,
            leadId: lead.id,
          })
      );

      let review = await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "claude_email_review",
          leadId: lead.id,
          message: `Review email for ${lead.companyName}`,
        },
        (stepTraceId) =>
          reviewEmail(email, lead, research, {
            campaignId,
            stepTraceId,
            leadId: lead.id,
          })
      );

      if (!review.passed) {
        logStepEvent({
          campaignId,
          agent: AGENT,
          action: "email_review_retry",
          leadId: lead.id,
          status: "retry",
          message: `Review failed — retrying once: ${review.failedCriteria.join(", ")}`,
        });

        email = await withStepTrace(
          {
            campaignId,
            agent: AGENT,
            action: "claude_email_rewrite",
            leadId: lead.id,
            message: `Rewrite email for ${lead.companyName}`,
          },
          (stepTraceId) =>
            writeEmail(lead, research, review.feedback, {
              campaignId,
              stepTraceId,
              leadId: lead.id,
            })
        );

        review = await withStepTrace(
          {
            campaignId,
            agent: AGENT,
            action: "claude_email_review_retry",
            leadId: lead.id,
            message: `Re-review email for ${lead.companyName}`,
          },
          (stepTraceId) =>
            reviewEmail(email, lead, research, {
              campaignId,
              stepTraceId,
              leadId: lead.id,
            })
        );
      }

      if (!review.passed) {
        return { ...email, needsHumanReview: true };
      }

      return email;
    }
  );
}

export async function writeAllEmails(leads, researches, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "write_emails_batch",
      message: `Writing emails for ${leads.length} leads`,
      completedMessage: (emails) => {
        const flagged = emails.filter((e) => e.needsHumanReview).length;
        return `Wrote ${emails.length} emails (${flagged} flagged for human review)`;
      },
    },
    async () =>
      Promise.all(
        leads.map((lead) => {
          const research = researches.find((r) => r.leadId === lead.id);
          return writeEmailWithReview(lead, research, logContext);
        })
      )
  );
}
