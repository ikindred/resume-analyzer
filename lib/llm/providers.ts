/**
 * Provider/model allowlist. Pure data, no env and no SDK imports, so client
 * components can import it. Server-side resolution lives in `selection.ts`.
 * Never add a model id here that is not a real API id.
 */

export const PROVIDERS = {
  anthropic: {
    label: "Anthropic",
    models: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Best balance for judging", tag: "Recommended" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fastest, lowest cost", tag: "Fast" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Hardest calls, final rerank", tag: "Quality" },
    ],
  },
  openai: {
    label: "OpenAI",
    models: [
      { id: "gpt-4o-mini", label: "GPT-4o mini", note: "Fast, lower cost", tag: "Fast" },
      { id: "gpt-4o", label: "GPT-4o", note: "Higher quality", tag: "Quality" },
    ],
  },
} as const;

export type ProviderId = keyof typeof PROVIDERS;

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

export interface ModelSelection {
  provider: ProviderId;
  model: string;
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PROVIDERS, value);
}

export function modelIds(provider: ProviderId): string[] {
  return PROVIDERS[provider].models.map((m) => m.id);
}

export function isAllowedModel(provider: ProviderId, model: string): boolean {
  return modelIds(provider).indexOf(model) !== -1;
}

/** Back-compat for clients that still send only `model`. */
export function findProviderOfModel(model: string): ProviderId | undefined {
  return PROVIDER_IDS.find((p) => isAllowedModel(p, model));
}
