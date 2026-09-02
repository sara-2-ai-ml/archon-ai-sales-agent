// ============================================
// AGENT 4 - OUTREACH
// ============================================

import { Resend } from "resend";
import { withStepTrace, logStepEvent } from "@/lib/logger";
import {
  assertSendAllowed,
  SendBlockedError,
} from "@/lib/guardrails/sendApproval";

const AGENT = "agent4_outreach";
const resend = new Resend(process.env.RESEND_API_KEY);

export async function sendEmail(email, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "send_email",
      leadId: email.leadId,
      message: `Sending to ${email.companyName}`,
      completedMessage: (result) => `Send result: ${result.status}`,
    },
    async (stepTraceId) => {
      try {
        assertSendAllowed(email, {
          campaignId,
          stepTraceId,
          agent: AGENT,
          leadId: email.leadId,
        });
      } catch (error) {
        if (error instanceof SendBlockedError) {
          return {
            leadId: email.leadId,
            companyName: email.companyName,
            email: email.to,
            status: "blocked",
            sentAt: null,
            followUpScheduled: email.followUpDate,
            blockReason: error.message,
          };
        }
        throw error;
      }

      if (
        !process.env.RESEND_API_KEY ||
        process.env.RESEND_API_KEY === "shto_api_key_ketu"
      ) {
        await withStepTrace(
          {
            campaignId,
            agent: AGENT,
            action: "demo_send",
            leadId: email.leadId,
            message: `Demo mode — simulated send to ${email.to}`,
          },
          async () => ({ simulated: true })
        );
        return {
          leadId: email.leadId,
          companyName: email.companyName,
          email: email.to,
          status: "sent",
          sentAt: new Date().toISOString(),
          followUpScheduled: email.followUpDate,
        };
      }

      await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "resend_api",
          leadId: email.leadId,
          message: `Resend API call for ${email.to}`,
        },
        () =>
          resend.emails.send({
            from: "onboarding@resend.dev",
            to: "saraperplexity12@gmail.com",
            subject: `[TO: ${email.to}] ${email.subject}`,
            text: email.body,
          })
      );

      return {
        leadId: email.leadId,
        companyName: email.companyName,
        email: email.to,
        status: "sent",
        sentAt: new Date().toISOString(),
        followUpScheduled: email.followUpDate,
      };
    }
  ).catch((error) => {
    logStepEvent({
      campaignId,
      agent: AGENT,
      action: "send_email",
      leadId: email.leadId,
      status: "error",
      message: `Failed to send to ${email.companyName}: ${error.message}`,
    });
    return {
      leadId: email.leadId,
      companyName: email.companyName,
      email: email.to,
      status: "failed",
      sentAt: new Date().toISOString(),
      followUpScheduled: email.followUpDate,
    };
  });
}

export async function sendAllEmails(emails, logContext = {}) {
  const results = [];
  for (const email of emails) {
    const result = await sendEmail(email, logContext);
    results.push(result);
    await new Promise((r) => setTimeout(r, 1000));
  }
  return results;
}
