import Link from "next/link";
import { PricingForm } from "@/components/settings/PricingForm";
import { SettingsForm } from "@/components/settings/SettingsForm";
import { Card, Chip, Notice } from "@/components/ui";
import { getPool } from "@/lib/db";
import { loadPageData } from "@/lib/pageData";
import {
  configuredEmbeddingModel,
  listPricing,
  markCurrent,
  pricedModelIds,
} from "@/lib/settings/pricing";
import { getEffectiveSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings · ResumeIQ" };

const money = (value: number | null): string => (value === null ? "—" : `$${value}`);

export default async function SettingsPage() {
  const result = await loadPageData("settings", async () => {
    const db = getPool();
    const [pricing, settings] = await Promise.all([listPricing(db), getEffectiveSettings(db)]);
    return { pricing, settings };
  });

  if (!result.ok) {
    return (
      <Notice tone="danger" role="alert">
        {result.error}
      </Notice>
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  const embeddingModel = configuredEmbeddingModel();
  const prices = markCurrent(result.data.pricing, today);
  const { settings } = result.data;

  return (
    <>
      <header>
        <h1 className="m-0 font-display text-[28px] font-bold text-fg">Settings</h1>
        <p className="mt-1 text-sm text-muted">Default models, data retention, the peso display rate and model prices.</p>
      </header>

      <SettingsForm
        initial={{
          provider: settings.provider,
          extractModel: settings.extractModel,
          judgeModel: settings.judgeModel,
          retentionMonths: settings.retentionMonths,
          usdToPhp: settings.usdToPhp,
        }}
        embeddingLabel={embeddingModel ?? "not configured"}
      />

      <Card className="overflow-hidden">
        <div className="px-5 py-4">
          <h2 className="m-0 text-[15px] font-bold text-fg">Model pricing</h2>
          <p className="mt-1 text-[13px] text-muted">
            USD per 1M tokens. The usage ledger prices each call with the latest row dated on or before the call.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-sm">
            <caption className="sr-only">Model prices in USD per million tokens, newest first for each model</caption>
            <thead>
              <tr className="text-left text-xs uppercase tracking-[0.05em] text-muted">
                <th scope="col" className="px-5 py-2.5 font-semibold">Model</th>
                <th scope="col" className="px-2 py-2.5 font-semibold">Effective from</th>
                <th scope="col" className="px-2 py-2.5 font-semibold">Input</th>
                <th scope="col" className="px-2 py-2.5 font-semibold">Output</th>
                <th scope="col" className="px-2 py-2.5 font-semibold">Cached input</th>
                <th scope="col" className="px-5 py-2.5 font-semibold">Cache write</th>
              </tr>
            </thead>
            <tbody>
              {prices.map((row) => (
                <tr key={`${row.model}-${row.effectiveFrom}`} className="border-t border-divider">
                  <td className="px-5 py-2.5 font-semibold text-fg">
                    {row.model}{" "}
                    {row.current ? <Chip tone="ok" className="ml-1 px-2 py-0.5 text-[11px] font-bold">Current</Chip> : null}
                  </td>
                  <td className="px-2 py-2.5">{row.effectiveFrom}</td>
                  <td className="px-2 py-2.5">{money(row.inputPerMtokUsd)}</td>
                  <td className="px-2 py-2.5">{money(row.outputPerMtokUsd)}</td>
                  <td className="px-2 py-2.5">{money(row.cachedInputPerMtokUsd)}</td>
                  <td className="px-5 py-2.5">{money(row.cacheWritePerMtokUsd)}</td>
                </tr>
              ))}
              {prices.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-6 text-muted">No prices yet. Calls are recorded without a cost until one is added.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <PricingForm models={pricedModelIds(embeddingModel)} today={today} />
      </Card>

      <p className="text-[13px] text-muted">
        Older screenings from before v2 are kept in{" "}
        <Link href="/saved" className="font-semibold text-accent-text underline">
          Legacy saved candidates
        </Link>
        .
      </p>
    </>
  );
}
