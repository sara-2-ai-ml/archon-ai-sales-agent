// ============================================
// AGENT 1 - LEAD FINDER
// ============================================

import { generateObjectWithSchemaRetry } from "@/lib/generateObjectWithRetry";
import { createAnthropicModel } from "@/lib/anthropicModel";
import { z } from "zod";
import { tavily } from "@tavily/core";
import { withStepTrace, logStepEvent } from "@/lib/logger";
import { validateLeadExtraction } from "@/lib/guardrails/outputValidation";
import {
  buildSearchQuery,
  buildFilterCriteriaBlock,
  applyLeadFilters,
} from "@/lib/agents/leadFilters";

const AGENT = "agent1_lead_finder";

const leadSchema = z.object({
  leads: z.array(
    z.object({
      id: z.string(),
      companyName: z.string(),
      website: z.string(),
      email: z.string(),
      contactName: z.string(),
      contactTitle: z.string(),
      industry: z.string(),
      size: z.string(),
      location: z.string(),
      techStack: z.array(z.string()),
    })
  ),
});

export async function findLeads(query, count = 5, filters = {}, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "find_leads",
      message: `Finding up to ${count} leads for query: ${query}`,
      completedMessage: (leads) => `Found ${leads.length} leads after filtering`,
    },
    async () => {
      if (!process.env.TAVILY_API_KEY) {
        logStepEvent({
          campaignId,
          agent: AGENT,
          action: "mock_lead_fallback",
          status: "fallback",
          message: "No TAVILY_API_KEY — using AI-generated leads",
        });
        return generateMockLeads(query, count, filters, logContext);
      }

      try {
        const tvly = tavily({ apiKey: process.env.TAVILY_API_KEY });
        const searchQuery = buildSearchQuery(query, filters);

        const searchResponse = await withStepTrace(
          {
            campaignId,
            agent: AGENT,
            action: "tavily_search",
            message: `Tavily search: ${searchQuery}`,
            completedMessage: (res) => `Tavily returned ${res.results?.length ?? 0} results`,
          },
          () =>
            tvly.search(searchQuery, {
              searchDepth: "advanced",
              maxResults: 10,
            })
        );

        const extractCount = Math.min(Math.max(count * 2, count), 15);
        const filterBlock = buildFilterCriteriaBlock(filters);

        const result = await withStepTrace(
          {
            campaignId,
            agent: AGENT,
            action: "claude_lead_extract",
            message: `Extract up to ${extractCount} leads from search results`,
          },
          async (stepTraceId) => {
            const generated = await generateObjectWithSchemaRetry({
              model: createAnthropicModel(),
              schema: leadSchema,
              prompt: `
        You are an expert sales prospector.
        I have performed a web search for: "${searchQuery}".
        Original user query: "${query}".

        Here are the web search results:
        ${JSON.stringify(searchResponse.results)}

        Your task is to analyze these search results and extract up to ${extractCount} realistic B2B companies that match the search query.
        ${filterBlock}

        For each company produce:
        - id: "lead_1", "lead_2", etc.
        - companyName: The actual name of the company found in the results
        - website: Their actual website URL from the results
        - email: Infer a likely email address based on their domain (e.g. info@domain.com)
        - contactName: If a name is mentioned, use it. Otherwise infer a plausible decision-maker name
        - contactTitle: Job title/role of the contact (e.g. CTO, VP of Sales) based on results or plausible inference
        - industry: Determine their industry (e.g. SaaS, E-commerce)
        - size: Estimate size using one of "1-10", "11-50", "51-200", "201-500", "500+" when possible
        - location: Extract location if available, else say "Unknown"
        - techStack: 2-5 technologies the company likely uses based on the search results (array of strings)

        IMPORTANT: ONLY extract companies present in the search results. Do NOT hallucinate.
        Prefer companies that satisfy the filtering criteria when specified.
      `,
            });

            return validateLeadExtraction(generated.object, AGENT, {
              campaignId,
              stepTraceId,
            });
          }
        );

        return applyLeadFilters(result.leads, filters, count);
      } catch (error) {
        logStepEvent({
          campaignId,
          agent: AGENT,
          action: "tavily_pipeline_fallback",
          status: "fallback",
          message: `Tavily pipeline failed (${error.message}) — using AI-generated leads`,
        });
        return generateMockLeads(query, count, filters, logContext);
      }
    }
  );
}

async function generateMockLeads(query, count, filters = {}, logContext = {}) {
  const { campaignId = null } = logContext;

  return withStepTrace(
    {
      campaignId,
      agent: AGENT,
      action: "mock_lead_generation",
      message: `Generating ${count} mock leads`,
      completedMessage: (leads) => `Generated ${leads.length} mock leads`,
    },
    async () => {
      const filterBlock = buildFilterCriteriaBlock(filters);

      const result = await withStepTrace(
        {
          campaignId,
          agent: AGENT,
          action: "claude_mock_lead_generate",
          message: `Claude mock generation for: ${query}`,
        },
        async (stepTraceId) => {
          const generated = await generateObjectWithSchemaRetry({
            model: createAnthropicModel(),
            schema: leadSchema,
            prompt: `
      Generate ${count} realistic B2B companies for this search: "${query}"
      ${filterBlock}

      For each company produce:
      - id: "lead_1", "lead_2", etc.
      - companyName: Realistic company name
      - website: https://www.example.com
      - email: info@example.com (use the company domain)
      - contactName: First and last name of a plausible decision-maker
      - contactTitle: Job title matching the target role when specified
      - industry: e.g. SaaS / FinTech / E-commerce / HealthTech
      - size: one of "1-10" / "11-50" / "51-200" / "201-500" / "500+"
      - location: City, Country
      - techStack: 2-5 technologies the company uses

      Make the companies feel real and varied. Use English only.
      All companies must match the filtering criteria when specified.
    `,
          });

          return validateLeadExtraction(generated.object, AGENT, {
            campaignId,
            stepTraceId,
          });
        }
      );

      return applyLeadFilters(result.leads, filters, count);
    }
  );
}
