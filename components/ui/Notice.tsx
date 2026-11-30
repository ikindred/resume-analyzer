import type { ReactNode } from "react";
import { cx } from "@/lib/ui/cx";
import { TONE_CLASSES, type Tone } from "@/lib/ui/tones";

interface NoticeProps {
  tone?: Tone;
  /** `alert` for errors the user must see now, `status` for progress text. */
  role?: "alert" | "status";
  className?: string;
  children: ReactNode;
}

export function Notice({ tone = "gate", role, className, children }: NoticeProps) {
  return (
    <div
      role={role}
      className={cx("rounded-control px-4 py-3 text-[13px] leading-normal", TONE_CLASSES[tone], className)}
    >
      {children}
    </div>
  );
}
