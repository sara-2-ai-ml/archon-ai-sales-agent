/**
 * Isolated Agent 2 tool-use smoke test — REAL Claude + optional Firecrawl.
 * Does NOT call Agent 1/3/5 or POST /api/campaign.
 *
 * Run ONLY when you explicitly want a live API check (~$0.02-0.03 Claude):
 *   node scripts/test-agent2-tool-use-real.mjs
 *
 * Requires: ANTHROPIC_API_KEY in .env / .env.local
 * Optional: FIRECRAWL_API_KEY for real scrape (otherwise mock scrape text)
 */

import { config } from "dotenv";
import { resolve } from "path";

config({ path: resolve(process.cwd(), ".env.local") });
config({ path: resolve(process.cwd(), ".env") });

const SAMPLE_LEAD = {
  id: "lead_1",
  companyName: "Acme Analytics",
  website: process.env.AGENT2_TEST_URL ?? "https://example.com",
  email: "hello@acme.example",
  contactName: "Jane Doe",
  contactTitle: "VP of Engineering, CTO",
  industry: "SaaS",
  size: "11-50",
  location: "Berlin, Germany",
  techStack: ["React"],
};

const SAMPLE_FILTERS = {
  companySize: "11-50",
  targetRole: "CTO",
  techStack: "React",
};

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error(
      "Missing ANTHROPIC_API_KEY. Add it to .env.local before running this script."
    );
    process.exit(1);
  }

  if (process.env.AGENT2_TOOL_USE_ALLOW_REAL !== "yes") {
    console.error(`
Refusing to call Claude API.

This script makes REAL API calls (~$0.02-0.03 for 1 lead).

To proceed, set:
  AGENT2_TOOL_USE_ALLOW_REAL=yes

Example (PowerShell):
  $env:AGENT2_TOOL_USE_ALLOW_REAL="yes"; node scripts/test-agent2-tool-use-real.mjs
`);
    process.exit(1);
  }

  const { researchCompanyWithTools, AGENT2_MAX_TOOL_STEPS } = await import(
    "../lib/agents/agent2_researcher_toolUse.js"
  );

  console.log("Agent 2 tool-use — isolated live test");
  console.log(`Lead: ${SAMPLE_LEAD.companyName} (${SAMPLE_LEAD.website})`);
  console.log(`Filters: ${JSON.stringify(SAMPLE_FILTERS)}`);
  console.log(`Max tool steps: ${AGENT2_MAX_TOOL_STEPS}\n`);

  const started = Date.now();
  const result = await researchCompanyWithTools(
    SAMPLE_LEAD,
    SAMPLE_FILTERS,
    { campaignId: "live_smoke_test" }
  );
  const elapsedMs = Date.now() - started;

  console.log(JSON.stringify(result, null, 2));
  console.log(`\nElapsed: ${elapsedMs}ms`);

  if (result.error) {
    console.error("\nLive test finished with error flag.");
    process.exit(1);
  }

  console.log("\nLive Agent 2 tool-use test completed.");
}

main().catch((error) => {
  console.error("Live test failed:", error);
  process.exit(1);
});
