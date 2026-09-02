import { NextResponse } from "next/server";
import { getPrisma } from "@/lib/prisma";
import { buildCampaignTraceReport } from "@/lib/traceTimeline";

export async function GET(req) {
  try {
    const { searchParams } = new URL(req.url);
    const campaignId = searchParams.get("id");
    const format = searchParams.get("format") ?? "text";

    if (!campaignId) {
      return NextResponse.json(
        { error: "Query param 'id' (campaignId) is required" },
        { status: 400 }
      );
    }

    let meta = null;
    try {
      meta = await getPrisma().campaign.findUnique({
        where: { id: campaignId },
        select: { query: true, status: true },
      });
    } catch {
      meta = null;
    }

    const report = buildCampaignTraceReport(campaignId, { meta });

    if (format === "json") {
      return NextResponse.json({
        campaignId: report.campaignId,
        meta,
        summary: report.summary,
        events: report.events,
        timeline: report.timeline,
        text: report.text,
      });
    }

    if (report.events.length === 0) {
      return new NextResponse(report.text, {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }

    return new NextResponse(report.text, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
