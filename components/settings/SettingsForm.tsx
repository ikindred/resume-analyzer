"use client";

import { useState } from "react";
import { Button, Card, Field, Input, ModelCard, Notice, ProviderToggle, type ProviderOption } from "@/components/ui";
import { PROVIDER_IDS, PROVIDERS, type ProviderId } from "@/lib/llm/providers";
import { MAX_RETENTION_MONTHS, MIN_RETENTION_MONTHS } from "@/lib/schemas/settings";
import { errorMessage, jsonRequest, requestJson } from "@/lib/ui/http";

export interface SettingsFormValues {
  provider: ProviderId;
  extractModel: string;
  judgeModel: string;
  retentionMonths: number;
  usdToPhp: number | null;
}

interface SettingsFormProps {
  initial: SettingsFormValues;
  embeddingLabel: string;
}

const PROVIDER_OPTIONS: ReadonlyArray<ProviderOption<ProviderId>> = PROVIDER_IDS.map((id) => ({
  id,
  label: PROVIDERS[id].label,
}));

/** Cheapest ("Fast") model extracts; the recommended one (else the fast one) judges. */
function modelDefaults(provider: ProviderId): { extract: string; judge: string } {
  const models = PROVIDERS[provider].models;
  const fast = models.find((m) => m.tag === "Fast") ?? models[0];
  const judge = models.find((m) => m.tag === "Recommended") ?? fast;
  return { extract: fast.id, judge: judge.id };
}

export function SettingsForm({ initial, embeddingLabel }: SettingsFormProps) {
  const [provider, setProvider] = useState(initial.provider);
  const [extractModel, setExtractModel] = useState(initial.extractModel);
  const [judgeModel, setJudgeModel] = useState(initial.judgeModel);
  const [retention, setRetention] = useState(String(initial.retentionMonths));
  const [rate, setRate] = useState(initial.usdToPhp === null ? "" : String(initial.usdToPhp));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  function chooseProvider(next: ProviderId) {
    const defaults = modelDefaults(next);
    setProvider(next);
    setExtractModel(defaults.extract);
    setJudgeModel(defaults.judge);
  }

  async function save() {
    const months = Number(retention);
    const phpRate = rate.trim() === "" ? null : Number(rate);
    if (!Number.isInteger(months) || months < MIN_RETENTION_MONTHS || months > MAX_RETENTION_MONTHS) {
      setMessage({ tone: "danger", text: `Retention must be a whole number of months from ${MIN_RETENTION_MONTHS} to ${MAX_RETENTION_MONTHS}.` });
      return;
    }
    if (phpRate !== null && !(Number.isFinite(phpRate) && phpRate > 0)) {
      setMessage({ tone: "danger", text: "The USD to PHP rate must be a positive number, or empty to show USD." });
      return;
    }

    setBusy(true);
    setMessage(null);
    try {
      await requestJson(
        "/api/settings",
        jsonRequest("PUT", {
          defaultProvider: provider,
          defaultExtractModel: extractModel,
          defaultJudgeModel: judgeModel,
          retentionMonths: months,
          usdToPhp: phpRate,
        }),
        "Could not save settings.",
      );
      setMessage({ tone: "ok", text: "Saved. New screenings use these defaults." });
    } catch (err) {
      setMessage({ tone: "danger", text: errorMessage(err, "Could not save settings.") });
    } finally {
      setBusy(false);
    }
  }

  const models = PROVIDERS[provider].models;

  return (
    <Card className="p-5">
      <h2 className="m-0 text-[15px] font-bold text-fg">Defaults</h2>
      <p className="mt-1 text-[13px] text-muted">
        Used when a screening does not pick its own. Saved values win over <code>.env.local</code>.
      </p>

      <div className="mt-4 flex flex-col gap-5">
        <ProviderToggle name="default-provider" legend="Default provider" options={PROVIDER_OPTIONS} value={provider} onChange={chooseProvider} />

        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-1.5 text-xs font-semibold uppercase tracking-[0.05em] text-muted">Extraction model</legend>
          {models.map((m) => (
            <ModelCard key={m.id} name="extract-model" value={m.id} label={m.label} note={m.note} tag={m.tag} selected={m.id === extractModel} onSelect={() => setExtractModel(m.id)} />
          ))}
        </fieldset>

        <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
          <legend className="mb-1.5 text-xs font-semibold uppercase tracking-[0.05em] text-muted">Criterion judge model</legend>
          {models.map((m) => (
            <ModelCard key={m.id} name="settings-judge-model" value={m.id} label={m.label} note={m.note} tag={m.tag} selected={m.id === judgeModel} onSelect={() => setJudgeModel(m.id)} />
          ))}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Retention (months)" htmlFor="retention-months" hint="Applicants are deleted this long after consent. Run `npm run purge-expired` to apply it.">
            <Input id="retention-months" type="number" inputMode="numeric" min={MIN_RETENTION_MONTHS} max={MAX_RETENTION_MONTHS} value={retention} onChange={(e) => setRetention(e.target.value)} />
          </Field>
          <Field label="USD to PHP rate" htmlFor="usd-to-php" hint="Display only. Leave empty to show costs in USD.">
            <Input id="usd-to-php" type="number" inputMode="decimal" step="any" min="0" value={rate} placeholder="e.g. 58.5" onChange={(e) => setRate(e.target.value)} />
          </Field>
        </div>

        <div className="rounded-control bg-subtle px-3.5 py-3 text-[13px] text-body">
          <div className="font-semibold text-fg">Embeddings: {embeddingLabel}</div>
          <div className="mt-0.5 text-xs">
            One embedding model per deployment, set in <code>.env.local</code>. Changing it needs a migration and <code>npm run reindex</code>.
          </div>
        </div>
      </div>

      {message ? (
        <Notice tone={message.tone} role={message.tone === "danger" ? "alert" : "status"} className="mt-4">
          {message.text}
        </Notice>
      ) : null}
      <div className="mt-4">
        <Button variant="primary" onClick={save} disabled={busy}>
          {busy ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </Card>
  );
}
