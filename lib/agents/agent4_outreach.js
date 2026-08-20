// ============================================
// AGENT 4 - OUTREACH
// ============================================

import { Resend } from "resend";
import { logEvent, logError } from "@/lib/logger";

const AGENT = "agent4_outreach";
const resend = new Resend(process.env.RESEND_API_KEY);

export async function sendEmail(email, logContext = {}) {
  const { campaignId = null } = logContext;
  const start = Date.now();

  logEvent({
    campaignId,
    agent: AGENT,
    leadId: email.leadId,
    status: "started",
    message: `Sending to ${email.companyName}`,
  });

  try {
    if (
      !process.env.RESEND_API_KEY ||
      process.env.RESEND_API_KEY === "shto_api_key_ketu"
    ) {
      logEvent({
        campaignId,
        agent: AGENT,
        leadId: email.leadId,
        status: "completed",
        durationMs: Date.now() - start,
        message: `Demo mode — simulated send to ${email.to}`,
      });
      return {
        leadId: email.leadId,
        companyName: email.companyName,
        email: email.to,
        status: "sent",
        sentAt: new Date().toISOString(),
        followUpScheduled: email.followUpDate,
      };
    }

    await resend.emails.send({
      from: "onboarding@resend.dev",
      to: "saraperplexity12@gmail.com",
      subject: `[TO: ${email.to}] ${email.subject}`,
      text: email.body,
    });

    logEvent({
      campaignId,
      agent: AGENT,
      leadId: email.leadId,
      status: "completed",
      durationMs: Date.now() - start,
      message: `Sent to ${email.companyName}`,
    });

    return {
      leadId: email.leadId,
      companyName: email.companyName,
      email: email.to,
      status: "sent",
      sentAt: new Date().toISOString(),
      followUpScheduled: email.followUpDate,
    };
  } catch (error) {
    logError(
      {
        campaignId,
        agent: AGENT,
        leadId: email.leadId,
        durationMs: Date.now() - start,
        message: `Failed to send to ${email.companyName}`,
      },
      error
    );

    return {
      leadId: email.leadId,
      companyName: email.companyName,
      email: email.to,
      status: "failed",
      sentAt: new Date().toISOString(),
      followUpScheduled: email.followUpDate,
    };
  }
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
