import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "@/lib/ui/cx";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "accent";

const VARIANT: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-primary text-primary-fg hover:opacity-90",
  secondary: "border border-line-strong bg-surface text-fg hover:bg-subtle",
  ghost: "text-accent-text hover:bg-accent-soft",
  danger: "border border-line-strong bg-surface text-danger-text hover:bg-danger-soft",
  accent: "bg-accent font-bold text-ink hover:opacity-90",
};

/** `min-h-11` = 44px: the minimum touch target for every interactive element. */
const BASE =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";

interface CommonProps {
  variant?: ButtonVariant;
  className?: string;
  children: ReactNode;
}

type ActionProps = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> & { href?: undefined };

type LinkProps = CommonProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "className" | "children" | "href"> & {
    href: string;
  };

export type ButtonProps = ActionProps | LinkProps;

function LinkButton({ variant = "secondary", className, children, href, ...anchor }: LinkProps) {
  return (
    <Link href={href} className={cx(BASE, VARIANT[variant], className)} {...anchor}>
      {children}
    </Link>
  );
}

function ActionButton({ variant = "secondary", className, children, type = "button", ...button }: ActionProps) {
  return (
    <button type={type} className={cx(BASE, VARIANT[variant], className)} {...button}>
      {children}
    </button>
  );
}

export function Button(props: ButtonProps) {
  return props.href !== undefined ? <LinkButton {...props} /> : <ActionButton {...props} />;
}
