import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import {
  buildSearchQuery,
  buildFilterCriteriaBlock,
  parseSizeBand,
  sizeMatches,
  roleMatches,
  techMatches,
  leadMatchesFilters,
  toLeadRecord,
  applyLeadFilters,
} from "@/lib/agents/leadFilters.js";
import { captureConsoleLogs, makeLead } from "./helpers/testUtils.mjs";

describe("leadFilters", () => {
  describe("buildSearchQuery", () => {
    it("returns trimmed query alone when no filters", () => {
      expect(buildSearchQuery("  SaaS startups  ", {})).toBe("SaaS startups");
    });

    it("appends filter terms to the search query", () => {
      expect(
        buildSearchQuery("SaaS startups", {
          companySize: "11-50",
          targetRole: "CTO",
          techStack: "React",
        })
      ).toBe("SaaS startups 11-50 employees CTO React");
    });
  });

  describe("buildFilterCriteriaBlock", () => {
    it("returns empty string when no filters are set", () => {
      expect(buildFilterCriteriaBlock({})).toBe("");
    });

    it("includes filter criteria lines when filters are set", () => {
      const block = buildFilterCriteriaBlock({
        companySize: "11-50",
        targetRole: "CTO",
        techStack: "React",
      });
      expect(block).toContain("Company size");
      expect(block).toContain("Target contact role");
      expect(block).toContain("Tech stack");
    });
  });

  describe("parseSizeBand", () => {
    it("normalizes known size bands", () => {
      expect(parseSizeBand("11-50")).toBe("11-50");
      expect(parseSizeBand("500+")).toBe("500+");
      expect(parseSizeBand("25")).toBe("11-50");
      expect(parseSizeBand("600")).toBe("500+");
    });

    it("returns null for empty input", () => {
      expect(parseSizeBand("")).toBeNull();
      expect(parseSizeBand(null)).toBeNull();
    });
  });

  describe("sizeMatches", () => {
    it("matches equivalent size bands", () => {
      expect(sizeMatches("11-50", "11-50")).toBe(true);
      expect(sizeMatches("25 employees", "11-50")).toBe(true);
    });

    it("rejects mismatched size bands", () => {
      expect(sizeMatches("500+", "11-50")).toBe(false);
    });

    it("passes when no filter size is provided", () => {
      expect(sizeMatches("11-50", undefined)).toBe(true);
    });
  });

  describe("roleMatches", () => {
    it("matches when title contains target role", () => {
      expect(roleMatches("VP of Engineering, CTO", "CTO")).toBe(true);
    });

    it("matches any role from a comma-separated list", () => {
      expect(roleMatches("VP of Sales", "CTO, VP of Sales")).toBe(true);
    });

    it("rejects missing title when filter is set", () => {
      expect(roleMatches("", "CTO")).toBe(false);
      expect(roleMatches(null, "CTO")).toBe(false);
    });
  });

  describe("techMatches", () => {
    it("matches when lead tech stack includes required tech", () => {
      expect(techMatches(["React", "Node.js"], "React")).toBe(true);
    });

    it("matches any required tech from comma-separated filter", () => {
      expect(techMatches(["PostgreSQL"], "React, PostgreSQL")).toBe(true);
    });

    it("rejects when no required tech matches", () => {
      expect(techMatches(["Vue"], "React")).toBe(false);
    });
  });

  describe("leadMatchesFilters", () => {
    it("requires all active filters to match", () => {
      const lead = makeLead();
      expect(
        leadMatchesFilters(lead, {
          companySize: "11-50",
          targetRole: "CTO",
          techStack: "React",
        })
      ).toBe(true);
    });

    it("fails when any filter does not match", () => {
      const lead = makeLead({ contactTitle: "HR Manager" });
      expect(
        leadMatchesFilters(lead, {
          companySize: "11-50",
          targetRole: "CTO",
          techStack: "React",
        })
      ).toBe(false);
    });
  });

  describe("toLeadRecord", () => {
    it("strips contactTitle and techStack from exported lead shape", () => {
      const lead = makeLead();
      const record = toLeadRecord(lead);
      expect(record).toMatchObject({
        id: lead.id,
        companyName: lead.companyName,
        website: lead.website,
        email: lead.email,
      });
      expect(record.contactTitle).toBeUndefined();
      expect(record.techStack).toBeUndefined();
    });
  });

  describe("applyLeadFilters", () => {
    let logs;

    beforeEach(() => {
      logs = captureConsoleLogs();
    });

    afterEach(() => {
      logs.restore();
    });

    it("returns only matching leads up to count", () => {
      const leads = [
        makeLead({ id: "lead_1", contactTitle: "CTO" }),
        makeLead({ id: "lead_2", contactTitle: "HR Manager" }),
        makeLead({ id: "lead_3", contactTitle: "CTO" }),
      ];

      const result = applyLeadFilters(leads, { targetRole: "CTO" }, 2);
      expect(result).toHaveLength(2);
      expect(result.every((lead) => lead.id === "lead_1" || lead.id === "lead_3")).toBe(true);
    });

    it("logs filtered event when leads are excluded", () => {
      const leads = [
        makeLead({ id: "lead_1", contactTitle: "CTO" }),
        makeLead({ id: "lead_2", contactTitle: "HR Manager" }),
      ];

      applyLeadFilters(leads, { targetRole: "CTO" }, 5);
      const events = logs.parse();
      expect(events.some((e) => e.action === "apply_lead_filters" && e.status === "filtered")).toBe(
        true
      );
    });

    it("does not log when all leads match", () => {
      applyLeadFilters([makeLead()], { targetRole: "CTO" }, 1);
      expect(logs.parse()).toHaveLength(0);
    });
  });
});
