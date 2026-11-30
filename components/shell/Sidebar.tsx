import Link from "next/link";
import { NavLinks } from "@/components/shell/NavLinks";
import { ThemeToggle } from "@/components/ThemeToggle";

interface SidebarProps {
  providerLabel: string;
  modelLabel: string;
}

export function Sidebar({ providerLabel, modelLabel }: SidebarProps) {
  return (
    <aside className="flex flex-col gap-4 bg-ink px-4 py-4 print:hidden md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:gap-7 md:py-6">
      <div className="flex items-center justify-between gap-2 px-2">
        <Link href="/jobs" className="flex min-h-11 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent font-display font-bold text-ink"
          >
            iQ
          </span>
          <span className="font-display text-lg font-bold text-white">
            ResumeIQ{" "}
            <span className="ml-1 rounded-full border border-teal-300/40 px-[7px] py-0.5 text-[11px] font-semibold text-teal-300">
              v2
            </span>
          </span>
        </Link>
        <div className="md:hidden">
          <ThemeToggle />
        </div>
      </div>

      <NavLinks />

      <form action="/auth/signout" method="post">
        <button
          type="submit"
          className="flex min-h-11 w-full items-center rounded-lg px-3 text-sm font-medium text-slate-300 transition hover:bg-ink-800/60 hover:text-white"
        >
          Sign out
        </button>
      </form>

      <div className="hidden items-end justify-between gap-3 md:mt-auto md:flex">
        <div className="min-w-0 flex-1 rounded-xl bg-ink-700 p-3 text-xs leading-normal">
          <div className="text-slate-400">Active model</div>
          <div className="mt-0.5 font-semibold text-white">{modelLabel}</div>
          <div className="text-slate-400">{providerLabel} · judge per criterion</div>
        </div>
        <ThemeToggle />
      </div>
    </aside>
  );
}
