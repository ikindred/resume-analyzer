import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LlmConfigError } from "@/lib/llm/errors";
import { getChatModel } from "@/lib/llm/models";

const temperatureOf = (model: unknown) => (model as { temperature?: number }).temperature;
const options = { maxTokens: 50 };

beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "sk-test");
  vi.stubEnv("ANTHROPIC_API_KEY", "ak-test");
});

afterEach(() => vi.unstubAllEnvs());

describe("getChatModel", () => {
  it("sets temperature 0 where the model accepts it", () => {
    expect(temperatureOf(getChatModel({ provider: "openai", model: "gpt-4o-mini" }, options))).toBe(0);
    expect(
      temperatureOf(getChatModel({ provider: "anthropic", model: "claude-haiku-5-5" }, options)),
    ).toBe(0);
  });

  it("leaves temperature unset for Claude Sonnet/Opus 5.x, which reject non-default values", () => {
    for (const model of ["claude-sonnet-5-5", "claude-opus-5-5"]) {
      expect(temperatureOf(getChatModel({ provider: "anthropic", model }, options))).not.toBe(0);
    }
  });

  it("names the missing key in a LlmConfigError", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "  ");
    expect(() => getChatModel({ provider: "anthropic", model: "claude-haiku-5-5" }, options)).toThrow(
      LlmConfigError,
    );
    expect(() => getChatModel({ provider: "anthropic", model: "claude-haiku-5-5" }, options)).toThrow(
      /ANTHROPIC_API_KEY is not configured/,
    );

    vi.stubEnv("OPENAI_API_KEY", "");
    expect(() => getChatModel({ provider: "openai", model: "gpt-4o" }, options)).toThrow(
      /OPENAI_API_KEY is not configured/,
    );
  });
});
