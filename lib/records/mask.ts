import type { ResumeAnalysis } from "@/lib/analyzeResume";

const EMPTY_CONTACT = { email: "", phone: "", location: "" } as const;

/** "jane.doe@example.com" → "j***@example.com". Empty stays empty. */
export function maskEmail(email: string | null | undefined): string {
  const value = (email ?? "").trim();
  const at = value.lastIndexOf("@");
  if (at < 1) return value ? "***" : "";
  return `${value[0]}***${value.slice(at)}`;
}

/** Keeps only the last 2 digits: "+63 917 123 4567" → "***67". */
export function maskPhone(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (!digits) return "";
  return `***${digits.slice(-2)}`;
}

/** Blank contact on an analysis returned to the client (the stored candidate keeps it). */
export function redactContactForClient(analysis: ResumeAnalysis): ResumeAnalysis {
  return { ...analysis, contactInfo: { ...EMPTY_CONTACT } };
}
