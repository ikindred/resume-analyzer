/** Server is missing a key or env value needed to reach the selected provider. */
export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}

/** Client asked for a provider/model that is not in the allowlist. */
export class LlmSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmSelectionError";
  }
}

/** Model output failed schema validation after the retry. */
export class StructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StructuredOutputError";
  }
}
