// ============================================
// AGENT 5 - CAMPAIGN REPORTER
// ============================================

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
      const sent = results.filter((result) => result.status === "sent").length;
      const failed = results.filter((result) => result.status === "failed").length;
      const unsent = results.filter(
        (result) => result.status === "unsent" || result.status === "pending"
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
