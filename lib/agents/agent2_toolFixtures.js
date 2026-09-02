/**
 * Agent 2 tool-use fixtures — static Claude step responses for $0 dev/tests.
 * Each step is one model turn: tool-call(s) or final text/JSON.
 */

/** @typedef {{ type: 'tool-call', toolName: string, input: object, toolCallId?: string }} FixtureToolCallStep */
/** @typedef {{ type: 'text', text: string }} FixtureTextStep */
/** @typedef {FixtureToolCallStep | FixtureTextStep} FixtureStep */

export const FIXTURE_SCRAPE_MARKDOWN = `# Acme Analytics
We build B2B sales analytics software for revenue teams.
Our stack includes React, PostgreSQL, and HubSpot integrations.
Contact our CTO team at hello@acme.example.`;

export const FIXTURE_RESEARCH_JSON = {
  problem:
    "Scaling outbound prospecting without adding SDR headcount is likely their main bottleneck.",
  product: "They sell B2B sales analytics software for revenue teams.",
  opportunity:
    "An AI outreach agent would automate top-of-funnel research and first-touch emails for their sales motion.",
  techStack: ["React", "PostgreSQL", "HubSpot"],
};

/** Happy path: scrape → filter check → final JSON brief */
export const HAPPY_PATH_FIXTURE_STEPS = [
  {
    type: "tool-call",
    toolName: "scrape_website",
    input: { url: "https://acme.example" },
    toolCallId: "fixture_scrape_1",
  },
  {
    type: "tool-call",
    toolName: "check_filter_match",
    input: { inferredTechStack: ["React", "PostgreSQL", "HubSpot"] },
    toolCallId: "fixture_filter_1",
  },
  {
    type: "text",
    text: JSON.stringify(FIXTURE_RESEARCH_JSON),
  },
];

/** Model keeps requesting tools until step cap (for maxSteps test) */
export const INFINITE_TOOL_FIXTURE_STEPS = Array.from({ length: 6 }, (_, i) => ({
  type: "tool-call",
  toolName: "scrape_website",
  input: { url: `https://loop-${i}.example` },
  toolCallId: `fixture_loop_${i}`,
}));

export function mockScrapeWebsite(url) {
  if (!url || url.includes("fail.example")) {
    return {
      success: false,
      url,
      markdown: "",
      error: "Mock scrape failed",
    };
  }
  return {
    success: true,
    url,
    markdown: FIXTURE_SCRAPE_MARKDOWN,
    sanitizedLength: FIXTURE_SCRAPE_MARKDOWN.length,
  };
}
