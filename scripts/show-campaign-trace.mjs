/**
 * Print a human-readable chronological trace for one campaign (2c).
 *
 * Usage:
 *   node scripts/show-campaign-trace.mjs <campaignId>
 *   node scripts/show-campaign-trace.mjs <campaignId> --file .logs/traces.jsonl
 *   type .logs\traces.jsonl | node scripts/show-campaign-trace.mjs <campaignId> --stdin
 */

import fs from "fs";
import { buildCampaignTraceReport, DEFAULT_TRACE_LOG_PATH } from "../lib/traceTimeline.js";

function printUsage() {
  console.log(`Usage: node scripts/show-campaign-trace.mjs <campaignId> [options]

Options:
  --file <path>   Trace JSONL file (default: ${DEFAULT_TRACE_LOG_PATH})
  --stdin         Read trace JSONL from stdin instead of file
  --json          Print JSON report instead of formatted text
  --help          Show this help
`);
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  return fs.promises.readFile(0, "utf8");
}

async function loadCampaignMeta(campaignId) {
  try {
    const { getPrisma } = await import("../lib/prisma.js");
    const campaign = await getPrisma().campaign.findUnique({
      where: { id: campaignId },
      select: { query: true, status: true },
    });
    return campaign;
  } catch {
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help")) {
    printUsage();
    process.exit(args.includes("--help") ? 0 : 1);
  }

  const campaignId = args[0];
  const fileFlagIndex = args.indexOf("--file");
  const filePath =
    fileFlagIndex >= 0 ? args[fileFlagIndex + 1] : DEFAULT_TRACE_LOG_PATH;
  const useStdin = args.includes("--stdin");
  const asJson = args.includes("--json");

  const [text, meta] = await Promise.all([
    useStdin ? readStdin() : Promise.resolve(null),
    loadCampaignMeta(campaignId),
  ]);

  const report = buildCampaignTraceReport(campaignId, {
    filePath: useStdin ? undefined : filePath,
    text: useStdin ? text : undefined,
    meta,
  });

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          campaignId: report.campaignId,
          summary: report.summary,
          timeline: report.timeline,
          text: report.text,
        },
        null,
        2
      )
    );
  } else {
    console.log(report.text);
  }

  if (report.events.length === 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`show-campaign-trace failed: ${error.message}`);
  process.exitCode = 1;
});
