import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cx } from "@/lib/ui/cx";

interface FieldProps {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  children: ReactNode;
}

export function Field({ label, htmlFor, hint, children }: FieldProps) {
  return (
    <div>
      <label
        htmlFor={htmlFor}
        className="block text-xs font-semibold uppercase tracking-[0.05em] text-muted"
      >
        {label}
      </label>
      <div className="mt-1.5">{children}</div>
      {hint ? <p className="mt-1.5 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

const CONTROL =
  "box-border w-full rounded-control border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-60";

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "className"> & {
  id: string;
  className?: string;
};

export function Input({ className, ...rest }: InputProps) {
  return <input className={cx(CONTROL, "h-11", className)} {...rest} />;
}

type TextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> & {
  id: string;
  className?: string;
};

export function Textarea({ className, ...rest }: TextareaProps) {
  return <textarea className={cx(CONTROL, "py-2.5", className)} {...rest} />;
}

type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "className"> & {
  id: string;
  className?: string;
};

export function Select({ className, children, ...rest }: SelectProps) {
  return (
    <select className={cx(CONTROL, "h-11", className)} {...rest}>
      {children}
    </select>
  );
}
