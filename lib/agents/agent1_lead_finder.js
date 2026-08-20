// ============================================
// AGENT 1 - LEAD FINDER
// ============================================

import { generateObject } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { z } from "zod";
import { tavily } from "@tavily/core";
import { logEvent, logError } from "@/lib/logger";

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

function buildSearchQuery(query, filters = {}) {
  const parts = [query.trim()];

  if (filters.companySize) {
    parts.push(`${filters.companySize} employees`);
  }
  if (filters.targetRole) {
    parts.push(filters.targetRole);
  }
  if (filters.techStack) {
    parts.push(filters.techStack);
  }

  return parts.filter(Boolean).join(" ");
}

function buildFilterCriteriaBlock(filters = {}) {
  const lines = [];

  if (filters.companySize) {
    lines.push(`- Company size: must be approximately ${filters.companySize} employees`);
  }
  if (filters.targetRole) {
    lines.push(`- Target contact role: ${filters.targetRole} (contactTitle must reflect this role when possible)`);
  }
  if (filters.techStack) {
    lines.push(`- Tech stack: company should use or mention ${filters.techStack}`);
  }

  if (lines.length === 0) return "";

  return `
        FILTERING CRITERIA — only include companies that match ALL of the following:
        ${lines.join("\n        ")}
        Exclude companies that clearly do not match these filters.
      `;
}

function parseSizeBand(sizeStr) {
  if (!sizeStr) return null;

  const s = String(sizeStr).toLowerCase();

  if (s.includes("500+") || /\b(5\d{2}|[6-9]\d{2}|\d{4,})\b/.test(s)) {
    return "500+";
  }

  const rangeMatch = s.match(/(\d+)\s*-\s*(\d+)/);
  if (rangeMatch) {
    return `${rangeMatch[1]}-${rangeMatch[2]}`;
  }

  const singleMatch = s.match(/(\d+)/);
  if (singleMatch) {
    const n = parseInt(singleMatch[1], 10);
    if (n <= 10) return "1-10";
    if (n <= 50) return "11-50";
    if (n <= 200) return "51-200";
    if (n <= 500) return "201-500";
    return "500+";
  }

  return sizeStr;
}

function sizeMatches(leadSize, filterSize) {
  if (!filterSize) return true;
  return parseSizeBand(leadSize) === parseSizeBand(filterSize);
}

function roleMatches(contactTitle, targetRole) {
  if (!targetRole) return true;
  if (!contactTitle) return false;

  const title = contactTitle.toLowerCase();
  return targetRole
    .split(",")
    .some((role) => {
      const r = role.trim().toLowerCase();
      return r && title.includes(r);
    });
}

function techMatches(leadTechStack, filterTechStack) {
  if (!filterTechStack) return true;

  const required = filterTechStack
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  const leadTech = (leadTechStack || []).map((t) => t.toLowerCase());

  return required.some((req) =>
    leadTech.some((lt) => lt.includes(req) || req.includes(lt))
  );
}

function leadMatchesFilters(lead, filters = {}) {
  return (
    sizeMatches(lead.size, filters.companySize) &&
    roleMatches(lead.contactTitle, filters.targetRole) &&
    techMatches(lead.techStack, filters.techStack)
  );
}

function toLeadRecord(lead) {
  return {
    id: lead.id,
    companyName: lead.companyName,
    website: lead.website,
    email: lead.email,
    contactName: lead.contactName,
    industry: lead.industry,
    size: lead.size,
    location: lead.location,
  };
}

function applyLeadFilters(leads, filters, count) {
  const filtered = leads.filter((lead) => leadMatchesFilters(lead, filters));
  const dropped = leads.length - filtered.length;

  if (dropped > 0) {
    logEvent({
      agent: AGENT,
      status: "filtered",
      message: `Excluded ${dropped} lead(s) that did not match filters`,
    });
  }

  return filtered.slice(0, count).map(toLeadRecord);
}

export async function findLeads(query, count = 5, filters = {}, logContext = {}) {
  const { campaignId = null } = logContext;
  const start = Date.now();
  logEvent({
    campaignId,
    agent: AGENT,
    status: "started",
    message: `Finding up to ${count} leads for query: ${query}`,
  });

  if (!process.env.TAVILY_API_KEY) {
    logEvent({
      campaignId,
      agent: AGENT,
      status: "fallback",
      message: "No TAVILY_API_KEY — using AI-generated leads",
    });
    return await generateMockLeads(query, count, filters, logContext);
  }

  try {
    const tvly = tavily({ apiKey: process.env.TAVILY_API_KEY });
    const searchQuery = buildSearchQuery(query, filters);

    logEvent({
      campaignId,
      agent: AGENT,
      status: "searching",
      message: `Tavily search: ${searchQuery}`,
    });
    const searchResponse = await tvly.search(searchQuery, {
      searchDepth: "advanced",
      maxResults: 10,
    });

    const extractCount = Math.min(Math.max(count * 2, count), 15);
    const filterBlock = buildFilterCriteriaBlock(filters);

    const result = await generateObject({
      model: anthropic("claude-sonnet-4-5-20250929"),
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

    const leads = applyLeadFilters(result.object.leads, filters, count);
    logEvent({
      campaignId,
      agent: AGENT,
      status: "completed",
      durationMs: Date.now() - start,
      message: `Found ${leads.length} leads after filtering`,
    });
    return leads;
  } catch (error) {
    logError(
      { campaignId, agent: AGENT, durationMs: Date.now() - start },
      error
    );
    logEvent({
      campaignId,
      agent: AGENT,
      status: "fallback",
      message: "Tavily failed — using AI-generated leads",
    });
    return await generateMockLeads(query, count, filters, logContext);
  }
}

async function generateMockLeads(query, count, filters = {}, logContext = {}) {
  const { campaignId = null } = logContext;
  const start = Date.now();
  logEvent({
    campaignId,
    agent: AGENT,
    status: "started",
    message: `Generating ${count} mock leads`,
  });

  try {
    const filterBlock = buildFilterCriteriaBlock(filters);

    const result = await generateObject({
      model: anthropic("claude-sonnet-4-5-20250929"),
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

    const leads = applyLeadFilters(result.object.leads, filters, count);
    logEvent({
      campaignId,
      agent: AGENT,
      status: "completed",
      durationMs: Date.now() - start,
      message: `Generated ${leads.length} mock leads`,
    });
    return leads;
  } catch (error) {
    logError(
      { campaignId, agent: AGENT, durationMs: Date.now() - start },
      error
    );
    throw error;
  }
}
