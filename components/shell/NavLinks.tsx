"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cx } from "@/lib/ui/cx";

const ICON = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  "aria-hidden": true,
} as const;

interface NavItem {
  href: string;
  label: string;
  isActive: (path: string) => boolean;
  icon: ReactNode;
}

const ITEMS: ReadonlyArray<NavItem> = [
  {
    href: "/jobs",
    label: "Jobs",
    isActive: (p) => p === "/jobs" || p.startsWith("/jobs/"),
    icon: (
      <svg {...ICON}>
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      </svg>
    ),
  },
  {
    href: "/screen",
    label: "Screen resumes",
    isActive: (p) => p === "/screen" || p.startsWith("/screen/"),
    icon: (
      <svg {...ICON}>
        <path d="M12 5v14M5 12h14" />
      </svg>
    ),
  },
  {
    href: "/talent-pool",
    label: "Talent pool",
    isActive: (p) => p.startsWith("/talent-pool"),
    icon: (
      <svg {...ICON}>
        <circle cx="9" cy="8" r="4" />
        <path d="M2 21c0-4 3-6 7-6s7 2 7 6" />
        <circle cx="18" cy="8" r="3" />
        <path d="M22 19c0-2.5-1.5-4-4-4.5" />
      </svg>
    ),
  },
  {
    href: "/settings",
    label: "Settings",
    isActive: (p) => p.startsWith("/settings"),
    icon: (
      <svg {...ICON}>
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1" />
      </svg>
    ),
  },
];

export function NavLinks() {
  const pathname = usePathname() ?? "";
  return (
    <nav aria-label="Main">
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0 md:flex-col">
        {ITEMS.map((item) => {
          const active = item.isActive(pathname);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cx(
                  "flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm transition",
                  active
                    ? "bg-ink-800 font-semibold text-white"
                    : "font-medium text-slate-300 hover:bg-ink-800/60 hover:text-white",
                )}
              >
                {item.icon}
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
