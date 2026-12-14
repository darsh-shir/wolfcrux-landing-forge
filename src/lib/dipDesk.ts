// Helpers for the Dip Desk page (times, money, summaries). The trading rules live in wdsEngine.ts.

export const NY = "America/New_York";
export const IST = "Asia/Kolkata";
/** Commission per share, each side. */
export const COMMISSION = 0.014;

/** New York date (YYYY-MM-DD), time as HHMM, and whether it's a weekend. */
export const nyNow = (at: Date = new Date()) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: NY, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short",
    })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hm: +p.hour * 100 + +p.minute, weekend: p.weekday === "Sat" || p.weekday === "Sun" };
};

/** Regular hours on a weekday (holidays aren't known here; a scan's session tells us). */
export const marketOpen = (at: Date = new Date()) => {
  const t = nyNow(at);
  return !t.weekend && t.hm >= 930 && t.hm < 1600;
};

const timeIn = (d: Date, tz: string, withDay: boolean) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour: "numeric", minute: "2-digit", ...(withDay ? { day: "numeric", month: "short" } : {}),
  }).format(d);

/** "Dec 10, 3:42 PM New York · 4 AM India" style. */
export const bothTimes = (iso: string | Date) => {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return `${timeIn(d, NY, true)} New York · ${timeIn(d, IST, true)} India`;
};

/** Today's clock in both places, e.g. "3:42 PM New York · 2:12 AM India". */
export const clockBoth = (d: Date = new Date()) => `${timeIn(d, NY, false)} New York · ${timeIn(d, IST, false)} India`;

export const usd = (n: number | null | undefined, decimals = 2) =>
  n == null || !Number.isFinite(n)
    ? "—"
    : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
export const pct = (n: number | null | undefined, decimals = 2) =>
  n == null || !Number.isFinite(n) ? "—" : `${n > 0 ? "+" : ""}${(n * 100).toFixed(decimals)}%`;
export const num = (n: number | null | undefined, decimals = 2) =>
  n == null || !Number.isFinite(n) ? "—" : n.toFixed(decimals);
/** Share count for an order ticket: 1,250 */
export const shareCount = (n: number) => n.toLocaleString("en-US");

export interface Summary {
  trades: number;
  winRate: number | null;
  avg: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  worst: number | null;
  losingStreak: number;
}

/** Summary over trades given oldest first (net returns as fractions). */
export function summarize(returns: number[]): Summary {
  const wins = returns.filter((r) => r > 0), losses = returns.filter((r) => r <= 0);
  const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  let streak = 0, longest = 0;
  for (const r of returns) {
    streak = r <= 0 ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  return {
    trades: returns.length,
    winRate: returns.length ? wins.length / returns.length : null,
    avg: mean(returns),
    avgWin: mean(wins),
    avgLoss: mean(losses),
    worst: returns.length ? Math.min(...returns) : null,
    losingStreak: longest,
  };
}

/** First day of a period that ends today (New York), or null for "all". */
export function periodStart(period: "30d" | "3m" | "12m" | "all"): string | null {
  if (period === "all") return null;
  const d = new Date(`${nyNow().date}T00:00:00Z`);
  if (period === "30d") d.setUTCDate(d.getUTCDate() - 30);
  if (period === "3m") d.setUTCMonth(d.getUTCMonth() - 3);
  if (period === "12m") d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d.toISOString().slice(0, 10);
}

/** Calendar days between two YYYY-MM-DD dates. */
export const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
