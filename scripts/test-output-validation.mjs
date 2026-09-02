/**
 * Manual guardrail checks — no Claude API calls.
 * Run: node scripts/test-output-validation.mjs
 */

import {
  validateLeadExtraction,
  validateResearchOutput,
  validateEmailDraft,
  validateEmailReview,
  OutputValidationError,
} from "../lib/guardrails/outputValidation.js";

function expectPass(label, fn) {
  try {
    fn();
    console.log(`  ✅ ${label}`);
  } catch (err) {
    console.error(`  ❌ ${label} — expected pass, got: ${err.message}`);
    process.exitCode = 1;
  }
}

function expectFail(label, fn) {
  try {
    fn();
    console.error(`  ❌ ${label} — expected fail, but passed`);
    process.exitCode = 1;
  } catch (err) {
    if (err instanceof OutputValidationError) {
      console.log(`  ✅ ${label} — blocked: ${err.message.slice(0, 80)}…`);
    } else {
      console.error(`  ❌ ${label} — wrong error type: ${err.message}`);
      process.exitCode = 1;
    }
  }
}

console.log("\nAgent 1 — lead extraction");
expectPass("valid lead batch", () =>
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
);
expectFail("missing email", () =>
  validateLeadExtraction({
    leads: [{ id: "lead_1", companyName: "X", website: "https://x.com", email: "" }],
  })
);

console.log("\nAgent 2 — research brief");
expectPass("valid research", () =>
  validateResearchOutput({
    problem: "Scaling outbound without adding headcount is their main bottleneck.",
    product: "They sell B2B analytics software for revenue teams.",
    opportunity: "An AI outreach agent would automate top-of-funnel prospecting for them.",
    techStack: ["Salesforce", "HubSpot", "React"],
  })
);
expectFail("techStack too short", () =>
  validateResearchOutput({
    problem: "Long enough problem statement here.",
    product: "Short product",
    opportunity: "Long enough opportunity statement here.",
    techStack: ["OnlyOne"],
  })
);

console.log("\nAgent 3 — email draft + review");
const validBody = [
  "Hi Jane, I noticed Acme is expanding across DACH and actively hiring SDRs this quarter.",
  "Teams at your stage often spend hours each day personalizing cold outreach and chasing replies.",
  "Our AI agent handles lead research and first-touch drafts so reps can focus on discovery calls.",
  "If useful, I can share two examples from similar SaaS companies in your space.",
  "Would a 15-minute walkthrough next week be worth a quick look?",
  "Best, Alex",
].join(" ");

expectPass("valid email draft", () =>
  validateEmailDraft({
    subject: "Quick idea for your outbound",
    body: validBody,
  })
);
expectFail("body too short", () =>
  validateEmailDraft({ subject: "Hi", body: "Too short." })
);
expectPass("valid review (passed)", () =>
  validateEmailReview({ passed: true, failedCriteria: [], feedback: "" })
);
expectFail("review failed without feedback", () =>
  validateEmailReview({ passed: false, failedCriteria: [], feedback: "" })
);

console.log(process.exitCode ? "\nSome checks failed.\n" : "\nAll guardrail checks passed.\n");
