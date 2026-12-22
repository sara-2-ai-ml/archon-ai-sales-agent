import { generateObject, NoObjectGeneratedError } from "ai";

/**
 * Retry structured generation when the provider returns content that cannot
 * be parsed or validated against the requested schema. Transport retries are
 * still handled separately by the AI SDK.
 */
export async function generateObjectWithSchemaRetry(options, retries = 1) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const retryInstruction =
        attempt > 0 && typeof options.prompt === "string"
          ? `\n\nRETRY: Your previous response did not match the required schema. Return every required field with the exact types requested. Do not add prose, markdown, or omit fields.`
          : "";

      return await generateObject({
        ...options,
        prompt:
          typeof options.prompt === "string"
            ? `${options.prompt}${retryInstruction}`
            : options.prompt,
      });
    } catch (error) {
      lastError = error;
      const schemaFailure = NoObjectGeneratedError.isInstance(error);
      if (!schemaFailure || attempt === retries) throw error;
      console.warn(
        JSON.stringify({
          event: "structured_output_retry",
          attempt: attempt + 1,
          error: error.message,
        })
      );
    }
  }

  throw lastError;
}
