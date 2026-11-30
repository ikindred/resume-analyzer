/** Display helpers. Pure and locale-fixed so server and client render the same text. */

const MIN_FRACTION_USD = 0.01;

function groupDigits(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fixed(amount: number): string {
  // Sub-cent run costs (a few cheap calls) would otherwise all read as 0.00.
  const digits = amount > 0 && amount < MIN_FRACTION_USD ? 4 : 2;
  const [whole, fraction] = amount.toFixed(digits).split(".");
  return `${groupDigits(whole)}.${fraction}`;
}

/** ₱ when a USD->PHP rate is configured, otherwise USD. Never invents a rate. */
export function formatMoney(usd: number, usdToPhp: number | null): string {
  return usdToPhp === null ? `$${fixed(usd)}` : `₱${fixed(usd * usdToPhp)}`;
}

export const PHP_RATE_HINT = "Set a USD to PHP rate in Settings to show pesos.";

export function formatYears(years: number | null): string {
  return years === null ? "—" : years.toFixed(1);
}

export function formatMonths(months: number | null): string {
  return months === null ? "—" : `${months} mo`;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function relativeTime(
  value: Date | string | null | undefined,
  now: Date = new Date(),
): string {
  if (!value) return "Never";
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "Never";

  const elapsed = now.getTime() - date.getTime();
  if (elapsed < MINUTE_MS) return "just now";
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m ago`;
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)}h ago`;
  if (elapsed < 30 * DAY_MS) return `${Math.floor(elapsed / DAY_MS)}d ago`;
  return `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}
