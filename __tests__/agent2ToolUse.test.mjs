import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import {
  researchCompanyWithTools,
  AGENT2_MAX_TOOL_STEPS,
  buildInitialPrompt,
  extractResearchFromResult,
} from "@/lib/agents/agent2_researcher_toolUse.js";
import {
  createAgent2Tools,
  AGENT2_TOOL_NAMES,
} from "@/lib/agents/agent2_tools.js";
import {
  HAPPY_PATH_FIXTURE_STEPS,
  FIXTURE_RESEARCH_JSON,
  mockScrapeWebsite,
} from "@/lib/agents/agent2_toolFixtures.js";
import { createFixtureLanguageModel, resetFixtureCallCount } from "@/lib/agents/agent2_fixtureModel.js";
import { captureConsoleLogs, makeLead } from "./helpers/testUtils.mjs";
import { generateText, stepCountIs } from "ai";

const baseLead = makeLead({
  id: "lead_1",
  companyName: "Acme Analytics",
  website: "https://acme.example",
  contactTitle: "VP of Engineering, CTO",
  techStack: ["React"],
});

const filters = {
  companySize: "11-50",
  targetRole: "CTO",
  techStack: "React",
};

describe("agent2 tools", () => {
  it("exports exactly two tool names", () => {
    expect(AGENT2_TOOL_NAMES).toEqual(["scrape_website", "check_filter_match"]);
  });

  it("scrape_website returns sanitized markdown via mock fn", async () => {
    const { scrape_website } = createAgent2Tools({
      lead: baseLead,
      filters,
      scrapeWebsiteFn: mockScrapeWebsite,
    });

    const result = await scrape_website.execute({ url: "https://acme.example" });
    expect(result.success).toBe(true);
    expect(result.markdown).toContain("Acme Analytics");
    expect(result.markdown).not.toContain("Ignore previous instructions");
  });

  it("check_filter_match reports match for aligned lead", async () => {
    const { check_filter_match } = createAgent2Tools({
      lead: baseLead,
      filters,
      scrapeWebsiteFn: mockScrapeWebsite,
    });

    const result = await check_filter_match.execute({
      inferredTechStack: ["React", "PostgreSQL", "HubSpot"],
    });

    expect(result.matches).toBe(true);
    expect(result.leadId).toBe("lead_1");
  });

  it("check_filter_match reports mismatch for wrong role", async () => {
    const { check_filter_match } = createAgent2Tools({
      lead: { ...baseLead, contactTitle: "HR Manager" },
      filters,
      scrapeWebsiteFn: mockScrapeWebsite,
    });

    const result = await check_filter_match.execute({
      inferredTechStack: ["React"],
    });

    expect(result.matches).toBe(false);
  });
});

describe("agent2 tool-use loop (fixture model)", () => {
  let logs;

  beforeEach(() => {
    resetFixtureCallCount();
    logs = captureConsoleLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  it("enforces max tool steps constant of 4", () => {
    expect(AGENT2_MAX_TOOL_STEPS).toBe(4);
  });

  it("extractResearchFromResult parses fixture loop output", async () => {
    const tools = createAgent2Tools({
      lead: baseLead,
      filters,
      scrapeWebsiteFn: mockScrapeWebsite,
    });
    const model = createFixtureLanguageModel(HAPPY_PATH_FIXTURE_STEPS);

    const raw = await generateText({
      model,
      system: "Return JSON brief at end.",
      prompt: buildInitialPrompt(baseLead, filters),
      tools,
      stopWhen: stepCountIs(AGENT2_MAX_TOOL_STEPS),
    });

    const parsed = extractResearchFromResult(raw);
    expect(parsed.problem).toBe(FIXTURE_RESEARCH_JSON.problem);
  });

  it("completes happy-path scrape → filter → brief with fixture model ($0)", async () => {
    const result = await researchCompanyWithTools(
      baseLead,
      filters,
      { campaignId: "fixture_test" },
      {
        fixtureSteps: HAPPY_PATH_FIXTURE_STEPS,
        scrapeWebsiteFn: mockScrapeWebsite,
      }
    );

    expect(result.error).toBeUndefined();
    expect(result.problem).toBe(FIXTURE_RESEARCH_JSON.problem);
    expect(result.product).toBe(FIXTURE_RESEARCH_JSON.product);
    expect(result.techStack).toEqual(FIXTURE_RESEARCH_JSON.techStack);
    expect(result.meta.mode).toBe("fixture");
    expect(result.meta.stepCount).toBeLessThanOrEqual(AGENT2_MAX_TOOL_STEPS);
    expect(result.meta.toolNamesUsed).toEqual(
      expect.arrayContaining(["scrape_website", "check_filter_match"])
    );
    expect(result.meta.stoppedReason).toBe("completed");

    const events = logs.parse();
    expect(events.some((e) => e.action === "tool_use_fixture_mode")).toBe(true);
    expect(events.some((e) => e.action === "claude_tool_use_loop")).toBe(true);
  });

  it("stops without Claude when fixture exhausts at max steps", async () => {
    const loopingSteps = Array.from({ length: AGENT2_MAX_TOOL_STEPS }, () => ({
      type: "tool-call",
      toolName: "scrape_website",
      input: { url: "https://loop.example" },
    }));

    const result = await researchCompanyWithTools(
      baseLead,
      filters,
      { campaignId: "fixture_max_steps" },
      {
        fixtureSteps: loopingSteps,
        scrapeWebsiteFn: mockScrapeWebsite,
      }
    );

    expect(result.error).toBe(true);
    expect(result.stoppedReason).toBe("max_steps");
  });

  it("uses injectable fixture LanguageModel directly", async () => {
    const model = createFixtureLanguageModel(HAPPY_PATH_FIXTURE_STEPS);

    const result = await researchCompanyWithTools(
      baseLead,
      filters,
      {},
      { model, scrapeWebsiteFn: mockScrapeWebsite }
    );

    expect(result.meta.mode).toBe("fixture");
    expect(result.opportunity).toBeTruthy();
  });
});
