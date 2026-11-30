import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/ui/cx";

type CardTag = "section" | "div" | "article" | "aside";

interface CardProps extends Omit<HTMLAttributes<HTMLElement>, "className" | "children"> {
  as?: CardTag;
  className?: string;
  children: ReactNode;
}

export function Card({ as: Tag = "section", className, children, ...rest }: CardProps) {
  return (
    <Tag className={cx("rounded-card border border-line bg-surface", className)} {...rest}>
      {children}
    </Tag>
  );
}
