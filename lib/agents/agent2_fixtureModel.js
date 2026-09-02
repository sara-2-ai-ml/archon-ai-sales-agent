/**
 * Minimal LanguageModelV3 fixture for Agent 2 tool-use tests ($0 Claude).
 */

let fixtureCallCounter = 0;

/**
 * @param {import('./agent2_toolFixtures.js').FixtureStep[]} steps
 * @returns {import('@ai-sdk/provider').LanguageModelV3}
 */
export function createFixtureLanguageModel(steps) {
  fixtureCallCounter = 0;

  return {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "agent2-fixture-model",
    supportedUrls: {},

    async doGenerate() {
      const step = steps[fixtureCallCounter];
      fixtureCallCounter += 1;

      if (!step) {
        throw new Error("Fixture model exhausted — no more canned steps");
      }

      if (step.type === "tool-call") {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: step.toolCallId ?? `fixture_call_${fixtureCallCounter}`,
              toolName: step.toolName,
              input: step.input,
            },
          ],
          finishReason: "tool-calls",
          usage: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
          warnings: [],
        };
      }

      return {
        content: [{ type: "text", text: step.text }],
        finishReason: "stop",
        usage: { inputTokens: 120, outputTokens: 180, totalTokens: 300 },
        warnings: [],
      };
    },

    async doStream() {
      throw new Error("Fixture model does not support streaming");
    },
  };
}

export function getFixtureCallCount() {
  return fixtureCallCounter;
}

export function resetFixtureCallCount() {
  fixtureCallCounter = 0;
}
