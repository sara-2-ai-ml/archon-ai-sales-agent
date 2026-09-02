/**
 * Agent 2 tools — scrape_website and check_filter_match only (Week 3).
 * Deterministic execute fns; scrape backend is injectable for mock vs Firecrawl.
 */

import { tool } from "ai";
import { z } from "zod";
import { sanitizeScrapedContent } from "../guardrails/scrapedContentSanitizer.js";
import { leadMatchesFilters } from "./leadFilters.js";

/**
 * Default scrape: Firecrawl when key present, otherwise deterministic mock text.
 * @param {string} url
 * @param {object} [logContext]
 */
export async function defaultScrapeWebsite(url, logContext = {}) {
  if (!url) {
    return { success: false, url, markdown: "", error: "Missing url" };
  }

  if (process.env.FIRECRAWL_API_KEY) {
    try {
      const { default: FirecrawlApp } = await import("@mendable/firecrawl-js");
      const firecrawl = new FirecrawlApp({ apiKey: process.env.FIRECRAWL_API_KEY });
      const result = await firecrawl.scrapeUrl(url, { formats: ["markdown"] });
      if (result.success) {
        const markdown = result.markdown || result.content || "";
        const sanitized = sanitizeScrapedContent(markdown, {
          ...logContext,
          agent: "agent2_researcher_toolUse",
        });
        return {
          success: true,
          url,
          markdown: sanitized,
          sanitizedLength: sanitized.length,
          source: "firecrawl",
        };
      }
      return {
        success: false,
        url,
        markdown: "",
        error: result.error ?? "Firecrawl scrape failed",
        source: "firecrawl",
      };
    } catch (error) {
      return {
        success: false,
        url,
        markdown: "",
        error: error.message,
        source: "firecrawl",
      };
    }
  }

  const fallback = `# ${url}\nMock website content for offline/dev scrape.\nTech: React, PostgreSQL.`;
  const sanitized = sanitizeScrapedContent(fallback, {
    ...logContext,
    agent: "agent2_researcher_toolUse",
  });
  return {
    success: true,
    url,
    markdown: sanitized,
    sanitizedLength: sanitized.length,
    source: "mock",
  };
}

/**
 * @param {object} params
 * @param {object} params.lead
 * @param {object} [params.filters]
 * @param {Function} [params.scrapeWebsiteFn]
 * @param {object} [params.logContext]
 */
export function createAgent2Tools({
  lead,
  filters = {},
  scrapeWebsiteFn = defaultScrapeWebsite,
  logContext = {},
}) {
  const scrape_website = tool({
    description:
      "Fetch and sanitize markdown from a company website URL before analysis. Call this first when a website is available.",
    inputSchema: z.object({
      url: z.string().min(1).describe("Company website URL to scrape"),
    }),
    execute: async ({ url }) => {
      const result = await scrapeWebsiteFn(url, logContext);
      return result;
    },
  });

  const check_filter_match = tool({
    description:
      "Check whether the lead matches campaign filter criteria (company size, target role, tech stack). Call after scraping when filters are set.",
    inputSchema: z.object({
      inferredTechStack: z
        .array(z.string())
        .optional()
        .describe("Technologies inferred from scraped content, if any"),
    }),
    execute: async ({ inferredTechStack }) => {
      const leadForCheck = {
        ...lead,
        techStack: inferredTechStack?.length ? inferredTechStack : lead.techStack ?? [],
      };

      const matches = leadMatchesFilters(leadForCheck, filters);
      const reasons = [];

      if (filters.companySize && !matches) {
        reasons.push(`size filter: expected ~${filters.companySize}, lead size ${lead.size}`);
      }
      if (filters.targetRole) {
        reasons.push(`role filter: target ${filters.targetRole}, title ${lead.contactTitle ?? "unknown"}`);
      }
      if (filters.techStack) {
        reasons.push(`tech filter: expected ${filters.techStack}`);
      }

      return {
        matches,
        leadId: lead.id,
        companyName: lead.companyName,
        appliedFilters: {
          companySize: filters.companySize ?? null,
          targetRole: filters.targetRole ?? null,
          techStack: filters.techStack ?? null,
        },
        checkedTechStack: leadForCheck.techStack,
        reasons: matches ? ["All active filters matched"] : reasons,
      };
    },
  });

  return { scrape_website, check_filter_match };
}

export const AGENT2_TOOL_NAMES = ["scrape_website", "check_filter_match"];
