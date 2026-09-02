/**
 * Pure deterministic lead search/filter helpers for Agent 1.
 * Extracted for unit testing without Claude/Tavily dependencies.
 */

import { logStepEvent } from "../logger.js";

const AGENT = "agent1_lead_finder";

export function buildSearchQuery(query, filters = {}) {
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

export function buildFilterCriteriaBlock(filters = {}) {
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

export function parseSizeBand(sizeStr) {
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

export function sizeMatches(leadSize, filterSize) {
  if (!filterSize) return true;
  return parseSizeBand(leadSize) === parseSizeBand(filterSize);
}

export function roleMatches(contactTitle, targetRole) {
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

export function techMatches(leadTechStack, filterTechStack) {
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

export function leadMatchesFilters(lead, filters = {}) {
  return (
    sizeMatches(lead.size, filters.companySize) &&
    roleMatches(lead.contactTitle, filters.targetRole) &&
    techMatches(lead.techStack, filters.techStack)
  );
}

export function toLeadRecord(lead) {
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

export function applyLeadFilters(leads, filters, count, logContext = {}) {
  const filtered = leads.filter((lead) => leadMatchesFilters(lead, filters));
  const dropped = leads.length - filtered.length;

  if (dropped > 0) {
    logStepEvent({
      campaignId: logContext.campaignId ?? null,
      agent: AGENT,
      action: "apply_lead_filters",
      status: "filtered",
      message: `Excluded ${dropped} lead(s) that did not match filters`,
    });
  }

  return filtered.slice(0, count).map(toLeadRecord);
}
