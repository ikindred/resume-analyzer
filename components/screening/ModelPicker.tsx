"use client";

import { ModelCard, ProviderToggle, type ProviderOption } from "@/components/ui";
import { PROVIDER_IDS, PROVIDERS, type ProviderId } from "@/lib/llm/providers";

interface ModelPickerProps {
  provider: ProviderId;
  judgeModel: string;
  /** Extraction model per provider (from the settings defaults). */
  extractModels: Record<ProviderId, string>;
  embeddingLabel: string;
  onProviderChange: (provider: ProviderId) => void;
  onJudgeModelChange: (model: string) => void;
}

const PROVIDER_OPTIONS: ReadonlyArray<ProviderOption<ProviderId>> = PROVIDER_IDS.map((id) => ({
  id,
  label: PROVIDERS[id].label,
}));

const EMBEDDING_NOTES: Readonly<Record<ProviderId, string>> = {
  anthropic:
    "Anthropic has no embeddings API. Embeddings are a pool-wide setting (OpenAI or Voyage), separate from the chat model. Changing them means re-indexing.",
  openai:
    "Embeddings are a pool-wide setting, separate from the chat model. Switching chat models is free; switching embeddings needs a re-index.",
};

function labelOf(provider: ProviderId, modelId: string): string {
  const found = PROVIDERS[provider].models.find((m) => m.id === modelId);
  return found ? found.label : modelId;
}

export function ModelPicker({
  provider,
  judgeModel,
  extractModels,
  embeddingLabel,
  onProviderChange,
  onJudgeModelChange,
}: ModelPickerProps) {
  return (
    <div>
      <ProviderToggle
        name="provider"
        legend="Provider"
        options={PROVIDER_OPTIONS}
        value={provider}
        onChange={onProviderChange}
      />

      <fieldset className="m-0 mt-3.5 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="sr-only">Criterion judge model</legend>
        {PROVIDERS[provider].models.map((model) => (
          <ModelCard
            key={model.id}
            name="judge-model"
            value={model.id}
            label={model.label}
            note={model.note}
            tag={model.tag}
            selected={model.id === judgeModel}
            onSelect={() => onJudgeModelChange(model.id)}
          />
        ))}
      </fieldset>

      <dl className="m-0 mt-4 flex flex-col gap-2.5 text-[13px]">
        <div className="flex justify-between gap-2.5">
          <dt className="text-muted">Extraction</dt>
          <dd className="m-0 font-bold text-fg">{labelOf(provider, extractModels[provider])}</dd>
        </div>
        <div className="flex justify-between gap-2.5">
          <dt className="text-muted">Criterion judge</dt>
          <dd className="m-0 font-bold text-fg">{labelOf(provider, judgeModel)}</dd>
        </div>
        <div className="flex justify-between gap-2.5">
          <dt className="text-muted">Embeddings</dt>
          <dd className="m-0 font-bold text-fg">{embeddingLabel}</dd>
        </div>
      </dl>
      <p className="mt-3 rounded-control bg-subtle px-3 py-2.5 text-xs leading-normal text-body">
        {EMBEDDING_NOTES[provider]}
      </p>
    </div>
  );
}
