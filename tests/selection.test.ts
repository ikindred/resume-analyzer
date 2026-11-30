import { describe, expect, it } from "vitest";
import { LlmConfigError, LlmSelectionError } from "@/lib/llm/errors";
import {
  findProviderOfModel,
  isAllowedModel,
  PROVIDER_IDS,
} from "@/lib/llm/providers";
import { resolveSelection } from "@/lib/llm/selection";

const env = (vars: Record<string, string> = {}) => vars as unknown as NodeJS.ProcessEnv;

describe("provider allowlist", () => {
  it("lists both providers and keeps models scoped to their provider", () => {
    expect(PROVIDER_IDS).toEqual(["anthropic", "openai"]);
    expect(isAllowedModel("openai", "gpt-4o")).toBe(true);
    expect(isAllowedModel("openai", "claude-sonnet-5-5")).toBe(false);
    expect(findProviderOfModel("claude-haiku-5-5")).toBe("anthropic");
    expect(findProviderOfModel("gpt-9")).toBeUndefined();
  });
});

describe("resolveSelection", () => {
  it("falls back to OpenAI gpt-4o-mini when nothing is requested or configured", () => {
    expect(resolveSelection(undefined, "extract", env())).toEqual({
      provider: "openai",
      model: "gpt-4o-mini",
    });
  });

  it("accepts an allowed provider + model", () => {
    expect(
      resolveSelection({ provider: "anthropic", model: "claude-opus-5-5" }, "judge", env()),
    ).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
  });

  it("infers the provider when a legacy client sends only a model", () => {
    expect(resolveSelection({ model: "gpt-4o" }, "extract", env())).toEqual({
      provider: "openai",
      model: "gpt-4o",
    });
  });

  it("uses a provider default model when only the provider is requested", () => {
    expect(resolveSelection({ provider: "anthropic" }, "judge", env())).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
    });
  });

  it("rejects unknown providers and models outside the allowlist", () => {
    expect(() => resolveSelection({ provider: "mistral" }, "extract", env())).toThrow(
      LlmSelectionError,
    );
    expect(() =>
      resolveSelection({ provider: "openai", model: "claude-sonnet-5-5" }, "extract", env()),
    ).toThrow(/not allowed for provider "openai"/);
    expect(() => resolveSelection({ model: "gpt-9" }, "extract", env())).toThrow(
      /Model "gpt-9" is not allowed/,
    );
  });

  it("treats blank or non-string values as not provided", () => {
    expect(resolveSelection({ provider: "  ", model: 5 }, "extract", env())).toEqual({
      provider: "openai",
      model: "gpt-4o-mini",
    });
  });

  it("uses DEFAULT_* env per role, and a request overrides it", () => {
    const e = env({
      DEFAULT_PROVIDER: "anthropic",
      DEFAULT_EXTRACT_MODEL: "claude-haiku-5-5",
      DEFAULT_JUDGE_MODEL: "claude-sonnet-5-5",
    });
    expect(resolveSelection(undefined, "extract", e).model).toBe("claude-haiku-5-5");
    expect(resolveSelection(undefined, "judge", e).model).toBe("claude-sonnet-5-5");
    expect(resolveSelection({ model: "gpt-4o" }, "judge", e)).toEqual({
      provider: "openai",
      model: "gpt-4o",
    });
  });

  it("ignores env models that belong to a different provider than the request", () => {
    const e = env({ DEFAULT_PROVIDER: "anthropic", DEFAULT_JUDGE_MODEL: "claude-opus-5-5" });
    expect(resolveSelection({ provider: "openai" }, "judge", e)).toEqual({
      provider: "openai",
      model: "gpt-4o-mini",
    });
  });

  it("fails loudly on a misconfigured env instead of guessing", () => {
    expect(() => resolveSelection(undefined, "extract", env({ DEFAULT_PROVIDER: "mistral" }))).toThrow(
      LlmConfigError,
    );
    expect(() =>
      resolveSelection(
        undefined,
        "extract",
        env({ DEFAULT_PROVIDER: "openai", DEFAULT_EXTRACT_MODEL: "claude-haiku-5-5" }),
      ),
    ).toThrow(LlmConfigError);
  });
});
