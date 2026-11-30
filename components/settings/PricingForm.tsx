"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { errorMessage, jsonRequest, requestJson } from "@/lib/ui/http";

interface PricingFormProps {
  models: string[];
  /** YYYY-MM-DD, computed on the server so the first render matches. */
  today: string;
}

const optionalPrice = (raw: string): number | null => (raw.trim() === "" ? null : Number(raw));

/** Adds a NEW dated price row. It never edits an existing row, so past costs stay explainable. */
export function PricingForm({ models, today }: PricingFormProps) {
  const router = useRouter();
  const [model, setModel] = useState(models[0] ?? "");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [cached, setCached] = useState("");
  const [cacheWrite, setCacheWrite] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  async function submit() {
    setBusy(true);
    setMessage(null);
    try {
      await requestJson(
        "/api/settings/pricing",
        jsonRequest("POST", {
          model,
          effectiveFrom,
          inputPerMtokUsd: Number(input),
          outputPerMtokUsd: Number(output),
          cachedInputPerMtokUsd: optionalPrice(cached),
          cacheWritePerMtokUsd: optionalPrice(cacheWrite),
        }),
        "Could not save the price.",
      );
      setMessage({ tone: "ok", text: "Price added. It applies from its effective date." });
      router.refresh();
    } catch (err) {
      setMessage({ tone: "danger", text: errorMessage(err, "Could not save the price.") });
    } finally {
      setBusy(false);
    }
  }

  const ready = model !== "" && input.trim() !== "" && output.trim() !== "";

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="border-t border-line px-5 py-4"
    >
      <h3 className="m-0 text-sm font-bold text-fg">Add a price</h3>
      <p className="mt-1 text-xs text-muted">
        USD per 1M tokens, from the provider&apos;s pricing page. This adds a new row; old rows are never edited.
      </p>
      <div className="mt-3 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Model" htmlFor="price-model">
          <Select id="price-model" value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Effective from" htmlFor="price-date">
          <Input id="price-date" type="date" min={today} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
        </Field>
        <Field label="Input" htmlFor="price-input">
          <Input id="price-input" type="number" inputMode="decimal" step="any" min="0" value={input} onChange={(e) => setInput(e.target.value)} />
        </Field>
        <Field label="Output" htmlFor="price-output">
          <Input id="price-output" type="number" inputMode="decimal" step="any" min="0" value={output} onChange={(e) => setOutput(e.target.value)} />
        </Field>
        <Field label="Cached input (optional)" htmlFor="price-cached">
          <Input id="price-cached" type="number" inputMode="decimal" step="any" min="0" value={cached} onChange={(e) => setCached(e.target.value)} />
        </Field>
        <Field label="Cache write (optional)" htmlFor="price-cache-write">
          <Input id="price-cache-write" type="number" inputMode="decimal" step="any" min="0" value={cacheWrite} onChange={(e) => setCacheWrite(e.target.value)} />
        </Field>
      </div>
      {message ? (
        <Notice tone={message.tone} role={message.tone === "danger" ? "alert" : "status"} className="mt-3">
          {message.text}
        </Notice>
      ) : null}
      <div className="mt-3">
        <Button type="submit" variant="primary" disabled={busy || !ready}>
          {busy ? "Saving…" : "Add price"}
        </Button>
      </div>
    </form>
  );
}
