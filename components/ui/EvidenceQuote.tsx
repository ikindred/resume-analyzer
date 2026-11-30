import type { ReactNode } from "react";

interface EvidenceQuoteProps {
  /** Citation tag such as `#exp-1 · Lead Engineer`. */
  tag: string;
  children: ReactNode;
}

export function EvidenceQuote({ tag, children }: EvidenceQuoteProps) {
  return (
    <blockquote className="mt-2.5 rounded-control border border-line bg-surface px-3.5 py-3 text-sm leading-normal text-body">
      <span className="mb-1.5 inline-block rounded-md bg-accent-soft px-[7px] py-0.5 text-[11px] font-bold text-accent-deep">
        {tag}
      </span>
      <br />
      {children}
    </blockquote>
  );
}
