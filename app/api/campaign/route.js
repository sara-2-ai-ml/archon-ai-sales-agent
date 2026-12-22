import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { logEvent, logError, withStepTrace, createStepTraceId } from "@/lib/logger";

export const maxDuration = 300;

const ROUTE_AGENT = "campaign_route";

export async function POST(req) {
  const campaignStart = Date.now();

  try {
    const { query, count = 5, companySize, targetRole, techStack } = await req.json();

    if (!query) {
      return NextResponse.json({ error: "Please enter what companies you are looking for!" }, { status: 400 });
    }

    // Load AI agents only for campaign runs. Keeping these out of module scope
    // prevents an optional provider (for example Resend) from crashing every
    // method on this route during serverless cold start.
    const [leadFinder, researcher, emailWriter, reporter] = await Promise.all([
      import("@/lib/agents/agent1_lead_finder"),
      import("@/lib/agents/agent2_researcher"),
      import("@/lib/agents/agent3_email_writer"),
      import("@/lib/agents/agent5_reporter"),
    ]);
    const { findLeads } = leadFinder;
    const { researchAllLeads } = researcher;
    const { writeAllEmails } = emailWriter;
    const { generateReport, generateInsights } = reporter;

    let dbCampaignId = "demo_id";
    let pipelineTraceId = createStepTraceId();
    try {
      const dbCampaign = await getPrisma().campaign.create({
        data: { 
          query, 
          requestedLeadCount: count,
          companySize: companySize || null,
          targetRole: targetRole || null,
          techStack: techStack || null
        }
      });
      dbCampaignId = dbCampaign.id;
      pipelineTraceId = createStepTraceId();
    } catch (e) {
      logError(
        { campaignId: dbCampaignId, agent: ROUTE_AGENT, action: "campaign_create", message: "Campaign create failed" },
        e
      );
    }

    logEvent({
      campaignId: dbCampaignId,
      stepTraceId: pipelineTraceId,
      agent: ROUTE_AGENT,
      action: "campaign_pipeline",
      status: "started",
      message: `Campaign started: ${query} (${count} leads)`,
    });

    const logContext = { campaignId: dbCampaignId };

    // 1. Leads
    const leads = await findLeads(query, count, {
      companySize: companySize || undefined,
      targetRole: targetRole || undefined,
      techStack: techStack || undefined,
    }, logContext);
    
    await withStepTrace(
      {
        campaignId: dbCampaignId,
        agent: ROUTE_AGENT,
        action: "persist_leads",
        message: `Persisting ${leads.length} leads`,
        completedMessage: () => "Leads persisted",
      },
      async () => {
        const dbLeads = await Promise.all(
          leads.map(lead => getPrisma().lead.create({
            data: {
              campaignId: dbCampaignId,
              companyName: lead.companyName,
              website: lead.website,
              email: lead.email,
              contactName: lead.contactName,
              industry: lead.industry,
              size: lead.size,
              location: lead.location,
            }
          }))
        );
        leads.forEach((l, i) => l.dbId = dbLeads[i].id);
      }
    ).catch((e) => {
      logError(
        { campaignId: dbCampaignId, agent: ROUTE_AGENT, action: "persist_leads", message: "Lead persist failed" },
        e
      );
      leads.forEach(l => l.dbId = "mock_" + l.id);
    });

    // 2. Research
    const researches = await researchAllLeads(leads, logContext);
    const successfulResearches = researches.filter((r) => !r.error);
    researches.forEach((r) => {
      const lead = leads.find((l) => l.id === r.leadId);
      r.dbLeadId = lead?.dbId || null;
      if (!r.error) {
        r.reviewStatus = "pending";
      }
    });

    try {
      await withStepTrace(
        {
          campaignId: dbCampaignId,
          agent: ROUTE_AGENT,
          action: "persist_research",
          message: `Persisting ${successfulResearches.length} research rows`,
        },
        () =>
          Promise.all(
            successfulResearches.map((r) =>
              getPrisma().research.create({
                data: {
                  leadId: leads.find((l) => l.id === r.leadId).dbId,
                  problem: r.problem,
                  product: r.product,
                  opportunity: r.opportunity,
                  techStack: JSON.stringify(r.techStack || []),
                },
              })
            )
          )
      );
    } catch (e) {
      logError(
        { campaignId: dbCampaignId, agent: ROUTE_AGENT, action: "persist_research", message: "Research persist failed" },
        e
      );
    }

    // 3. Write Emails (draft queue) — skip leads whose research failed
    const leadsWithResearch = leads.filter((lead) =>
      successfulResearches.some((r) => r.leadId === lead.id)
    );
    const emails = await writeAllEmails(leadsWithResearch, successfulResearches, logContext);
    emails.forEach((e) => {
      const lead = leads.find((l) => l.id === e.leadId);
      e.dbLeadId = lead?.dbId || null;
      e.reviewStatus = "pending";
      e.regenerateCount = 0;
      e.status = "unsent";
    });

    try {
      await withStepTrace(
        {
          campaignId: dbCampaignId,
          agent: ROUTE_AGENT,
          action: "persist_outreach",
          message: `Persisting ${emails.length} outreach drafts`,
        },
        () =>
          Promise.all(
            emails.map(email => {
              return getPrisma().outreach.create({
                data: {
                  leadId: leads.find(l => l.id === email.leadId).dbId,
                  subject: email.subject || "No Subject",
                  body: email.body || "No Body",
                  status: "pending",
                  reviewStatus: "pending",
                  needsHumanReview: email.needsHumanReview === true,
                  sentAt: null,
                  followUpScheduled: email.followUpDate ? new Date(email.followUpDate) : null,
                }
              });
            })
          )
      );
    } catch (e) {
      logError(
        { campaignId: dbCampaignId, agent: ROUTE_AGENT, action: "persist_outreach", message: "Outreach persist failed" },
        e
      );
    }

    // 4. Draft report (before approval/send)
    const draftResults = emails.map((email) => ({
      leadId: email.leadId,
      companyName: email.companyName,
      email: email.to,
      status: "unsent",
      sentAt: null,
      followUpScheduled: email.followUpDate,
    }));
    const report = await generateReport(draftResults, logContext);
    const insights = await generateInsights(report, logContext);

    try {
      await withStepTrace(
        {
          campaignId: dbCampaignId,
          agent: ROUTE_AGENT,
          action: "campaign_finalize",
          message: "Finalizing campaign in DB",
        },
        () =>
          getPrisma().campaign.update({
            where: { id: dbCampaignId },
            data: {
              totalLeads: report.totalLeads,
              emailsSent: report.emailsSent || 0,
              openRate: report.openRate,
              replyRate: report.replyRate,
              status: "completed"
            }
          })
      );
    } catch (e) {
      logError(
        { campaignId: dbCampaignId, agent: ROUTE_AGENT, action: "campaign_finalize", message: "Campaign finalize failed" },
        e
      );
    }

    logEvent({
      campaignId: dbCampaignId,
      stepTraceId: pipelineTraceId,
      agent: ROUTE_AGENT,
      action: "campaign_pipeline",
      status: "completed",
      durationMs: Date.now() - campaignStart,
      message: `Campaign completed with ${leads.length} leads and ${emails.length} email drafts`,
    });

    return NextResponse.json({
      success: true,
      campaignId: dbCampaignId,
      leads,
      researches,
      emails,
      report,
      insights,
    });

  } catch (error) {
    logError(
      {
        agent: ROUTE_AGENT,
        action: "campaign_pipeline",
        durationMs: Date.now() - campaignStart,
        message: "Campaign POST failed",
      },
      error
    );
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function GET(req) {
  try {
    const db = getPrisma();
    const { searchParams } = new URL(req.url);
    const campaignId = searchParams.get("id");

    if (campaignId) {
      const campaign = await db.campaign.findUnique({
        where: { id: campaignId },
        include: {
          leads: {
            include: {
              research: true,
              outreach: true,
            },
            orderBy: { createdAt: "asc" },
          },
        },
      });

      if (!campaign) {
        return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
      }

      const leads = campaign.leads.map((lead) => ({
        id: lead.id,
        dbId: lead.id,
        companyName: lead.companyName,
        website: lead.website,
        email: lead.email,
        contactName: lead.contactName,
        industry: lead.industry,
        size: lead.size,
        location: lead.location,
      }));

      const researches = campaign.leads
        .filter((lead) => lead.research)
        .map((lead) => {
          let parsedTechStack = [];
          try {
            parsedTechStack = JSON.parse(lead.research.techStack || "[]");
          } catch {
            parsedTechStack = [];
          }
          return {
            leadId: lead.id,
            dbLeadId: lead.id,
            companyName: lead.companyName,
            problem: lead.research.problem,
            product: lead.research.product,
            opportunity: lead.research.opportunity,
            techStack: parsedTechStack,
            reviewStatus: lead.research.reviewStatus,
          };
        });

      const emails = campaign.leads
        .filter((lead) => lead.outreach)
        .map((lead) => ({
          leadId: lead.id,
          dbLeadId: lead.id,
          companyName: lead.companyName,
          to: lead.email,
          subject: lead.outreach.subject,
          body: lead.outreach.body,
          status: lead.outreach.status,
          reviewStatus: lead.outreach.reviewStatus,
          needsHumanReview: lead.outreach.needsHumanReview,
          regenerateCount: lead.outreach.regenerateCount,
          sentAt: lead.outreach.sentAt,
          followUpDate: lead.outreach.followUpScheduled,
        }));

      const reportLeads = campaign.leads.map((lead) => ({
        leadId: lead.id,
        companyName: lead.companyName,
        email: lead.email,
        status: lead.outreach?.status === "sent" ? "sent" : "unsent",
        sentAt: lead.outreach?.sentAt ?? null,
        followUpScheduled: lead.outreach?.followUpScheduled ?? null,
      }));

      return NextResponse.json({
        campaign: {
          id: campaign.id,
          query: campaign.query,
          requestedLeadCount: campaign.requestedLeadCount,
          companySize: campaign.companySize,
          targetRole: campaign.targetRole,
          techStack: campaign.techStack,
          status: campaign.status,
          createdAt: campaign.createdAt,
        },
        leads,
        researches,
        emails,
        report: {
          totalLeads: reportLeads.length,
          emailsSent: reportLeads.filter((lead) => lead.status === "sent").length,
          emailsUnsent: reportLeads.filter((lead) => lead.status !== "sent").length,
          openRate: campaign.openRate,
          replyRate: campaign.replyRate,
          trackingAvailable: campaign.replyRate != null,
          leads: reportLeads,
        },
      });
    }

    const campaignsRaw = await db.campaign.findMany({
      orderBy: { createdAt: "desc" },
      take: 20,
      include: {
        leads: {
          include: {
            outreach: true
          }
        }
      }
    });

    const campaigns = campaignsRaw.map(c => {
      const sentEmails = c.leads.filter(l => l.outreach?.status === "sent").length;
      return {
        id: c.id,
        query: c.query,
        requestedLeadCount: c.requestedLeadCount,
        totalLeads: c.totalLeads,
        emailsSent: sentEmails,
        status: c.status,
        createdAt: c.createdAt,
      };
    });

    return NextResponse.json({ campaigns });
  } catch (error) {
    logError({ agent: ROUTE_AGENT, message: "Campaign history fetch failed" }, error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(req) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    
    if (!id) {
      return NextResponse.json({ error: "Missing campaign id" }, { status: 400 });
    }

    await getPrisma().campaign.delete({
      where: { id }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    logError({ agent: ROUTE_AGENT, message: "Campaign delete failed" }, error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(req) {
  try {
    const { type, action, dbLeadId, subject, body } = await req.json();

    if (!type || !action || !dbLeadId) {
      return NextResponse.json({ error: "type, action and dbLeadId are required" }, { status: 400 });
    }

    if (String(dbLeadId).startsWith("mock_")) {
      return NextResponse.json({ success: true, skipped: true });
    }

    if (type === "research") {
      if (!["approved", "skipped"].includes(action)) {
        return NextResponse.json({ error: "Invalid research action" }, { status: 400 });
      }

      await getPrisma().research.update({
        where: { leadId: dbLeadId },
        data: { reviewStatus: action },
      });

      return NextResponse.json({ success: true, reviewStatus: action });
    }

    if (type === "email") {
      const outreach = await getPrisma().outreach.findUnique({
        where: { leadId: dbLeadId },
        include: { lead: true },
      });
      if (!outreach) {
        return NextResponse.json({ error: "Outreach not found" }, { status: 404 });
      }

      if (action === "regenerated") {
        await getPrisma().outreach.update({
          where: { leadId: dbLeadId },
          data: {
            subject: subject || undefined,
            body: body || undefined,
            reviewStatus: "pending",
            regenerateCount: { increment: 1 },
          },
        });
        return NextResponse.json({ success: true, reviewStatus: "regenerated" });
      }

      if (!["approved", "skipped", "edit", "approve_all"].includes(action)) {
        return NextResponse.json({ error: "Invalid email action" }, { status: 400 });
      }

      if (action === "edit") {
        await getPrisma().outreach.update({
          where: { leadId: dbLeadId },
          data: {
            subject: subject,
            body: body,
          },
        });
        return NextResponse.json({ success: true, reviewStatus: outreach.reviewStatus });
      }

      if (action === "approve_all") {
        const { sendEmail } = await import("@/lib/agents/agent4_outreach");
        // Fetch all pending outreach for this campaign based on lead's campaign
        const pendingOutreach = await getPrisma().outreach.findMany({
          where: { 
            reviewStatus: "pending",
            lead: { campaignId: outreach.lead.campaignId }
          },
          include: { lead: true }
        });

        let sentCount = 0;
        for (const outr of pendingOutreach) {
          const sendResult = await sendEmail({
            leadId: outr.leadId,
            companyName: outr.lead.companyName,
            to: outr.lead.email,
            subject: outr.subject,
            body: outr.body,
            followUpDate: outr.followUpScheduled ? outr.followUpScheduled.toISOString() : null,
            needsHumanReview: outr.needsHumanReview,
            reviewStatus: outr.reviewStatus,
            humanApproved: true,
          }, { campaignId: outreach.lead.campaignId });

          await getPrisma().outreach.update({
            where: { id: outr.id },
            data: {
              reviewStatus: "approved",
              status:
                sendResult.status === "sent"
                  ? "sent"
                  : sendResult.status === "blocked"
                    ? "blocked"
                    : "failed",
              sentAt: sendResult.sentAt ? new Date(sendResult.sentAt) : null,
            },
          });
          if (sendResult.status === "sent") sentCount++;
          // Wait briefly to avoid rate limits
          await new Promise(r => setTimeout(r, 200));
        }

        return NextResponse.json({
          success: true,
          reviewStatus: "approved",
          sentCount,
          totalApproved: pendingOutreach.length
        });
      }

      if (action === "approved") {
        const { sendEmail } = await import("@/lib/agents/agent4_outreach");
        if (outreach.status === "sent") {
          return NextResponse.json({
            success: true,
            reviewStatus: outreach.reviewStatus,
            status: "sent",
            sentAt: outreach.sentAt,
          });
        }

        const sendResult = await sendEmail({
          leadId: outreach.leadId,
          companyName: outreach.lead.companyName,
          to: outreach.lead.email,
          subject: outreach.subject,
          body: outreach.body,
          followUpDate: outreach.followUpScheduled ? outreach.followUpScheduled.toISOString() : null,
          needsHumanReview: outreach.needsHumanReview,
          reviewStatus: outreach.reviewStatus,
          humanApproved: true,
        }, { campaignId: outreach.lead.campaignId });

        const updated = await getPrisma().outreach.update({
          where: { leadId: dbLeadId },
          data: {
            reviewStatus: "approved",
            status:
              sendResult.status === "sent"
                ? "sent"
                : sendResult.status === "blocked"
                  ? "blocked"
                  : "failed",
            sentAt: sendResult.sentAt ? new Date(sendResult.sentAt) : null,
          },
        });
        return NextResponse.json({
          success: true,
          reviewStatus: "approved",
          status: updated.status,
          sentAt: updated.sentAt,
          blockReason: sendResult.blockReason ?? null,
        });
      }

      await getPrisma().outreach.update({
        where: { leadId: dbLeadId },
        data: { reviewStatus: action },
      });
      return NextResponse.json({ success: true, reviewStatus: action, status: "unsent" });
    }

    return NextResponse.json({ error: "Invalid type" }, { status: 400 });
  } catch (error) {
    logError({ agent: ROUTE_AGENT, message: "Campaign PATCH failed" }, error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
