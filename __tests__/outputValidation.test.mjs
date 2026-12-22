import { describe, it, expect } from "@jest/globals";
import {
  validateLeadExtraction,
  validateResearchOutput,
  validateEmailDraft,
  normalizeEmailDraft,
  validateEmailReview,
  OutputValidationError,
  countWords,
} from "@/lib/guardrails/outputValidation.js";

const validBody = [
  "Hi Jane, I noticed Acme is expanding across DACH and actively hiring SDRs this quarter.",
  "Teams at your stage often spend hours each day personalizing cold outreach and chasing replies.",
  "Our AI agent handles lead research and first-touch drafts so reps can focus on discovery calls.",
  "If useful, I can share two examples from similar SaaS companies in your space.",
  "Would a 15-minute walkthrough next week be worth a quick look?",
  "Best, Alex",
].join(" ");

describe("outputValidation", () => {
  describe("countWords", () => {
    it("counts words in normal text", () => {
      expect(countWords("one two three")).toBe(3);
    });

    it("returns 0 for empty input", () => {
      expect(countWords("")).toBe(0);
      expect(countWords(null)).toBe(0);
    });
  });

  describe("Agent 1 — lead extraction", () => {
    it("accepts a valid lead batch", () => {
      expect(() =>
        validateLeadExtraction({
          leads: [
            {
              id: "lead_1",
              companyName: "Acme GmbH",
              website: "https://acme.example",
              email: "info@acme.example",
              contactName: "Jane Doe",
              contactTitle: "CTO",
              industry: "SaaS",
              size: "11-50",
              location: "Berlin, Germany",
              techStack: ["React", "PostgreSQL"],
            },
          ],
        })
      ).not.toThrow();
    });

    it("blocks missing email", () => {
      expect(() =>
        validateLeadExtraction({
          leads: [{ id: "lead_1", companyName: "X", website: "https://x.com", email: "" }],
        })
      ).toThrow(OutputValidationError);
    });
  });

  describe("Agent 2 — research brief", () => {
    it("accepts valid research", () => {
      expect(() =>
        validateResearchOutput({
          problem: "Scaling outbound without adding headcount is their main bottleneck.",
          product: "They sell B2B analytics software for revenue teams.",
          opportunity: "An AI outreach agent would automate top-of-funnel prospecting for them.",
          techStack: ["Salesforce", "HubSpot", "React"],
        })
      ).not.toThrow();
    });

    it("blocks techStack that is too short", () => {
      expect(() =>
        validateResearchOutput({
          problem: "Long enough problem statement here.",
          product: "Short product",
          opportunity: "Long enough opportunity statement here.",
          techStack: ["OnlyOne"],
        })
      ).toThrow(OutputValidationError);
    });
  });

  describe("Agent 3 — email draft + review", () => {
    it("accepts a valid email draft", () => {
      expect(() =>
        validateEmailDraft({
          subject: "Quick idea for your outbound",
          body: validBody,
        })
      ).not.toThrow();
    });

    it("blocks body that is too short", () => {
      expect(() =>
        validateEmailDraft({ subject: "Hi", body: "Too short." })
      ).toThrow(OutputValidationError);
    });

    it("normalizes a small email length overrun to 150 words", () => {
      const draft = normalizeEmailDraft({
        subject: "Quick idea",
        body: Array.from({ length: 155 }, (_, i) => `word${i + 1}`).join(" "),
      });

      expect(countWords(draft.body)).toBe(150);
      expect(() => validateEmailDraft(draft)).not.toThrow();
    });

    it("accepts a valid review (passed)", () => {
      expect(() =>
        validateEmailReview({ passed: true, failedCriteria: [], feedback: "" })
      ).not.toThrow();
    });

    it("blocks review failed without feedback", () => {
      expect(() =>
        validateEmailReview({ passed: false, failedCriteria: [], feedback: "" })
      ).toThrow(OutputValidationError);
    });
  });
});
