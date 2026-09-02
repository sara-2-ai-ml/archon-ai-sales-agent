// ============================================
// AGENT 5 - REPORTER
// ============================================

import { generateText } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { withStepTrace } from "@/lib/logger";

const AGENT = "agent5_reporter";

export async function generateReport(results, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "generate_report",
      message: "Generating campaign report",
      completedMessage: (report) =>
        `Report: ${report.emailsSent} sent, ${report.emailsUnsent} unsent, ${report.emailsFailed} failed`,
    },
    async () => {
      const sent = results.filter((r) => r.status === "sent").length;
      const failed = results.filter((r) => r.status === "failed").length;
      const unsent = results.filter(
        (r) => r.status === "unsent" || r.status === "pending"
      ).length;

      return {
        totalLeads: results.length,
        emailsSent: sent,
        emailsUnsent: unsent,
        emailsFailed: failed,
        openRate: null,
        replyRate: null,
        trackingAvailable: false,
        leads: results,
        generatedAt: new Date().toISOString(),
      };
    }
  );
}

export async function generateInsights(report, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "generate_insights",
      message: "Generating AI insights",
      completedMessage: () => "AI insights generated",
    },
    async () => {
      const result = await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "claude_insights",
          message: "Claude insights generation",
        },
        () =>
          generateText({
            model: anthropic("claude-sonnet-4-5-20250929"),
            prompt: `
      You are a sales performance analyst. Analyze this outreach campaign.

      Campaign stats:
      - Total leads targeted: ${report.totalLeads}
      - Emails sent: ${report.emailsSent}
      - Emails pending human approval: ${report.emailsUnsent}
      - Emails failed: ${report.emailsFailed}
      - Open rate: ${report.trackingAvailable ? `${report.openRate}%` : "not tracked yet (no webhook integration)"}
      - Reply rate: ${report.trackingAvailable ? `${report.replyRate}%` : "not tracked yet (no webhook integration)"}

      IMPORTANT CONTEXT: This system uses Human-in-the-Loop approval.
      Emails marked as 'unsent' are PENDING USER APPROVAL — this is 
      intentional, not a failure. Do NOT rate the campaign as Poor 
      because of unsent emails.

      Provide exactly 3 insights:
      1. Performance rating: [Excellent/Good/Average/Poor] — based on 
         lead quality and email quality, NOT sent count
      2. What worked well: one sentence
      3. What to improve: one actionable sentence

      Max 90 words. English only. Be direct.
    `,
          })
      );

      return result.text;
    }
  );
}
