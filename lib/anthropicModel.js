import { anthropic } from "@ai-sdk/anthropic";

export const ANTHROPIC_MODEL_ID =
  process.env.ANTHROPIC_MODEL || "claude-sonnet-5";

export function createAnthropicModel() {
  return anthropic(ANTHROPIC_MODEL_ID);
}
