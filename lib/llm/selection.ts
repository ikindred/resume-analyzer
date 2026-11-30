import { LlmConfigError, LlmSelectionError } from "@/lib/llm/errors";
import {
  findProviderOfModel,
  isAllowedModel,
  isProviderId,
  type ModelSelection,
  type ProviderId,
} from "@/lib/llm/providers";

export type ModelRole = "extract" | "judge";

export interface SelectionInput {
  provider?: unknown;
  model?: unknown;
}

/** Used when no DEFAULT_* env is set; keeps v1 behaviour (OpenAI gpt-4o-mini). */
const FALLBACK_PROVIDER: ProviderId = "openai";
const FALLBACK_MODEL: Record<ProviderId, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-5-5",
};

function clean(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** `process.env` or any plain object (the settings overlay builds one). */
type EnvLike = Record<string, string | undefined>;

function envProvider(env: EnvLike): ProviderId {
  const raw = clean(env.DEFAULT_PROVIDER);
  if (raw === undefined) return FALLBACK_PROVIDER;
  if (!isProviderId(raw)) {
    throw new LlmConfigError(`DEFAULT_PROVIDER "${raw}" is not a supported provider.`);
  }
  return raw;
}

function defaultModelFor(
  provider: ProviderId,
  role: ModelRole,
  env: EnvLike,
): string {
  const configuredProvider = clean(env.DEFAULT_PROVIDER);
  const key = role === "extract" ? "DEFAULT_EXTRACT_MODEL" : "DEFAULT_JUDGE_MODEL";
  const configuredModel = clean(env[key]);
  if (configuredProvider === provider && configuredModel !== undefined) {
    if (!isAllowedModel(provider, configuredModel)) {
      throw new LlmConfigError(
        `${key} "${configuredModel}" is not an allowed ${provider} model.`,
      );
    }
    return configuredModel;
  }
  return FALLBACK_MODEL[provider];
}

/**
 * Resolve the provider/model for a call: request value, then DEFAULT_* env,
 * then the built-in fallback. Request values must be in the allowlist.
 */
export function resolveSelection(
  input: SelectionInput | undefined,
  role: ModelRole,
  env: EnvLike = process.env,
): ModelSelection {
  const reqProvider = clean(input?.provider);
  const reqModel = clean(input?.model);

  if (reqProvider !== undefined && !isProviderId(reqProvider)) {
    throw new LlmSelectionError(`Unknown provider "${reqProvider}".`);
  }

  if (reqModel !== undefined) {
    const provider = reqProvider ?? findProviderOfModel(reqModel);
    if (provider === undefined || !isAllowedModel(provider, reqModel)) {
      throw new LlmSelectionError(
        `Model "${reqModel}" is not allowed${reqProvider ? ` for provider "${reqProvider}"` : ""}.`,
      );
    }
    return { provider, model: reqModel };
  }

  const provider = reqProvider ?? envProvider(env);
  return { provider, model: defaultModelFor(provider, role, env) };
}
