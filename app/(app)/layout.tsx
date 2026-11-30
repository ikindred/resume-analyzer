import { Sidebar } from "@/components/shell/Sidebar";
import { PROVIDERS } from "@/lib/llm/providers";
import { getEffectiveSettings } from "@/lib/settings/settings";

// Settings live in the database, so the shell (active-model card) is rendered per request.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const settings = await getEffectiveSettings();
  const provider = PROVIDERS[settings.provider];
  const model = provider.models.find((m) => m.id === settings.judgeModel);

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-control focus:bg-surface focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-fg focus:shadow-lg"
      >
        Skip to main content
      </a>
      <Sidebar providerLabel={provider.label} modelLabel={model?.label ?? settings.judgeModel} />
      <main id="main" className="min-w-0 flex-1 px-4 pb-12 pt-6 md:px-9 md:pt-7">
        <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6">{children}</div>
      </main>
    </div>
  );
}
