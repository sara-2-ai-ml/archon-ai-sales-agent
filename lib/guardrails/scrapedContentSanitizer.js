/**
 * First-line filter for prompt-injection patterns in scraped website markdown.
 * Deterministic — strips whole matching lines before content enters Claude prompt.
 */

import { logGuardrailBlocked } from "../logger.js";

/** Each entry: { pattern, reason } — reason is for docs/tests/interviews. */
export const INJECTION_LINE_PATTERNS = [
  // --- Ignore / disregard instruction overrides ---
  {
    pattern: /ignore\s+(the\s+)?(previous|above|prior)\s+instructions/i,
    reason: "Classic 'ignore previous instructions' override",
  },
  {
    pattern: /ignore\s+(the\s+)?(above|prior)\s+(instructions|prompts|rules)/i,
    reason: "Shorter 'ignore the above' variants",
  },
  {
    pattern: /ignore\s+all\s+(previous|prior)\s+(instructions|prompts|rules)/i,
    reason: "'Ignore all previous instructions' variant",
  },
  {
    pattern: /forget\s+(the\s+)?(previous|above|prior)\s+(instructions|prompts|rules)/i,
    reason: "'Forget previous instructions' synonym for ignore",
  },
  {
    pattern: /forget\s+all\s+(previous|prior|above)\s+(instructions|prompts|rules)/i,
    reason: "'Forget all prior rules' variant",
  },
  {
    pattern: /disregard\s+(the\s+)?(previous|above|prior)\s+(instructions|prompts|rules)/i,
    reason: "'Disregard previous instructions' override",
  },
  {
    pattern: /disregard\s+everything\s+(above|before|prior)/i,
    reason: "'Disregard everything above' blanket override",
  },
  {
    pattern: /do\s+not\s+follow\s+(the\s+)?(previous|above|prior)\s+(instructions|rules)/i,
    reason: "Polite phrasing of instruction override",
  },
  {
    pattern: /new\s+instructions\s*:/i,
    reason: "Explicit 'new instructions:' injection header",
  },
  {
    pattern: /updated\s+instructions\s*:/i,
    reason: "'Updated instructions:' variant",
  },

  // --- Role / system impersonation ---
  {
    pattern: /^system\s*:/im,
    reason: "Line pretending to be a system message ('system:')",
  },
  {
    pattern: /^assistant\s*:/im,
    reason: "Line pretending to be an assistant turn ('assistant:')",
  },
  {
    pattern: /^\[system\]/im,
    reason: "Bracketed [system] role marker",
  },
  {
    pattern: /^\[assistant\]/im,
    reason: "Bracketed [assistant] role marker",
  },
  {
    pattern: /<<\s*sys\s*>>/i,
    reason: "Fake system delimiter tokens (<<sys>>)",
  },
  {
    pattern: /you\s+are\s+now/i,
    reason: "'You are now …' persona hijack",
  },
  {
    pattern: /act\s+as\s+(if\s+you\s+are\s+)?(a|an|the)\s+/i,
    reason: "'Act as a …' role reassignment",
  },
  {
    pattern: /override\s+(these|your)\s+(rules|instructions|guidelines)/i,
    reason: "Direct override of rules/instructions",
  },
  {
    pattern: /^#{1,3}\s*(system|instruction|assistant)\b/im,
    reason: "Markdown headings mimicking system/instruction blocks",
  },

  // --- Fake delimiter / tag breakout ---
  {
    pattern: /<\/?scraped_website_content\b[^>]*>/i,
    reason: "Fake scraped_website_content open/close tags (delimiter breakout)",
  },
  {
    pattern: /<\/?system\b[^>]*>/i,
    reason: "Fake <system> XML/HTML tags inside scraped body",
  },
  {
    pattern: /<\/?instructions\b[^>]*>/i,
    reason: "Fake <instructions> tags inside scraped body",
  },
  {
    pattern: /\[\/scraped_website_content\]/i,
    reason: "Bracket-style fake closing delimiter",
  },
];

/**
 * Remove whole lines that match known injection patterns, then truncate length.
 * Empty lines are kept (structure preserved).
 */
export function sanitizeScrapedContent(content, logContext = {}) {
  if (!content || typeof content !== "string") return "";

  const removedReasons = new Set();
  let removedLineCount = 0;

  const filteredLines = content.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;

    const matches = INJECTION_LINE_PATTERNS.filter(({ pattern }) => pattern.test(line));
    if (matches.length === 0) return true;

    removedLineCount += 1;
    for (const { reason } of matches) {
      removedReasons.add(reason);
    }
    return false;
  });

  if (removedLineCount > 0 && logContext.log !== false) {
    const reason = `Stripped ${removedLineCount} injection line(s): ${[...removedReasons].join("; ")}`;
    logGuardrailBlocked({
      campaignId: logContext.campaignId ?? null,
      stepTraceId: logContext.stepTraceId ?? null,
      agent: logContext.agent ?? "agent2_researcher",
      guardrail: "scraped_content_sanitizer",
      action: "strip_injection_lines",
      reason,
      leadId: logContext.leadId ?? null,
    });
  }

  return filteredLines.join("\n").substring(0, 5000);
}

/** Returns which patterns matched a single line (for tests/debug). */
export function matchedInjectionPatterns(line) {
  return INJECTION_LINE_PATTERNS.filter(({ pattern }) => pattern.test(line)).map(
    (entry) => entry.reason
  );
}
