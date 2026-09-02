import { jest } from "@jest/globals";

export function captureConsoleLogs() {
  const lines = [];
  const spy = jest.spyOn(console, "log").mockImplementation((...args) => {
    lines.push(args.join(" "));
  });

  return {
    lines,
    parse() {
      return lines.map((line) => JSON.parse(line));
    },
    guardrailEvents() {
      return this.parse().filter((entry) => entry.event === "guardrail_blocked");
    },
    restore() {
      spy.mockRestore();
    },
  };
}

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const TRACE_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

export function makeLead(overrides = {}) {
  return {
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
    ...overrides,
  };
}
