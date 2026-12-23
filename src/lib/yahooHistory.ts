// Daily price history from Yahoo Finance's chart API, through the Cloudflare proxy.
//
// TipRanks' getHistoricalPriceExtended now blocks our proxy (403 / 525 since
// Dec 2026). Yahoo's chart endpoint answers through it:
//   https://query1.finance.yahoo.com/v8/finance/chart/<SYM>?range=2y&interval=1d
// Prices are split-adjusted (not dividend-adjusted), like TipRanks' were.

const PROXY = "https://wolfcrux-market-proxy.pc-shiroiya25.workers.dev/?url=";

export interface DailyBar {
  date: string; // YYYY-MM-DD (exchange date)
  open: number;
  high: number;
  low: number;
  close: number;
  previousClose: number;
  volume: number;
}

const RANGES: [number, string][] = [
  [28, "1mo"],
  [90, "3mo"],
  [180, "6mo"],
  [365, "1y"],
  [730, "2y"],
  [1825, "5y"],
  [3650, "10y"],
];

/** Yahoo writes share classes with a dash (BRK-B), not a dot. */
const yahooSymbol = (sym: string) => sym.trim().toUpperCase().replace(/\./g, "-");

/**
 * Daily bars covering at least the last `daysBack` calendar days, oldest first.
 * Throws with a short reason (HTTP status, "No data") on failure.
 */
export const fetchDailyBars = async (sym: string, daysBack: number): Promise<DailyBar[]> => {
  const range = (RANGES.find(([d]) => d >= daysBack) || RANGES[RANGES.length - 1])[1];
  const target = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol(sym)
  )}?range=${range}&interval=1d&includePrePost=false&events=div%2Csplit`;
  const res = await fetch(`${PROXY}${encodeURIComponent(target)}`);
  if (!res.ok) throw new Error(res.status === 404 ? "Unknown symbol" : `HTTP ${res.status}`);
  const json = await res.json();
  const r = json?.chart?.result?.[0];
  if (!r) throw new Error(json?.chart?.error?.description || "No data");
  const ts: number[] = r.timestamp || [];
  const q = r.indicators?.quote?.[0] || {};
  const gmtoffset = Number(r.meta?.gmtoffset) || 0;
  const cutoff = Date.now() / 1000 - daysBack * 86400;
  const bars: DailyBar[] = [];
  let prev = Number(r.meta?.chartPreviousClose) || 0;
  for (let i = 0; i < ts.length; i++) {
    const close = Number(q.close?.[i]);
    if (!(close > 0)) continue; // Yahoo leaves gaps as null
    const bar: DailyBar = {
      date: new Date((ts[i] + gmtoffset) * 1000).toISOString().slice(0, 10),
      open: Number(q.open?.[i]) || close,
      high: Number(q.high?.[i]) || close,
      low: Number(q.low?.[i]) || close,
      close,
      previousClose: prev || close,
      volume: Number(q.volume?.[i]) || 0,
    };
    prev = close;
    if (ts[i] >= cutoff) bars.push(bar);
  }
  if (!bars.length) throw new Error("No data");
  return bars;
};
