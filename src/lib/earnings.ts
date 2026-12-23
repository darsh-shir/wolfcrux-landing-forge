// Earnings calendar adapter (Finviz).
//
// TipRanks' earnings APIs (/api/earnings/getByDate, /api/earnings/getCalendar)
// now block our proxy (403 / 525 since Dec 2026). Finviz's calendar page loads
//   https://finviz.com/api/calendar/earnings?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&page=N
// which returns one day (dateFrom) in pages of 50, US companies only, times in
// New York time. Prices come from the TipRanks GetQuotes endpoint, which still
// works. Rows keep the shape the Earnings UI already expects; fields Finviz
// doesn't have (analyst ratings, Smart Score, fiscal quarter, EPS range) are 0.

import { normalizeTipranksQuotes, type ExtendedHoursQuote } from "@/lib/tipranksQuote";

const PROXY = "https://wolfcrux-market-proxy.pc-shiroiya25.workers.dev/?url=";
const QUOTES_API = "https://marketsv3.tipranks.com/api/quotes/GetQuotes?app_name=tr&v=2&tickers=";
const MAX_PAGES = 12; // 600 companies; the busiest days have ~400

export interface NormalizedEarning {
  ticker: string;
  name: string;
  sector: string;
  marketCap: number;
  price: number;
  change: { percent: number; amount: number };
  /** Pre-market / after-hours move (e.g. the reaction to the report). */
  extended?: ExtendedHoursQuote | null;
  earning: {
    isConfirm: boolean;
    reportOnTimeOfDay: string; // PreMarket | AfterHours | Other
    value: number;
    lastYearValue: number;
    fiscalPeriod: number;
    fiscalYear: number;
    salesEstimate: number;
    salesActual?: number | null;
    lowEstimateEps: number;
    highEstimateEps: number;
    reportedEPS: number | null;
  };
  analystRatings: {
    consensus: {
      id: string;
      buy: number;
      sell: number;
      hold: number;
      total: number;
      priceTarget: { value: number };
    };
  };
  smartScore: { value: number };
}

export interface EarningsCalendarDay {
  date: string; // YYYY-MM-DD
  count: number;
  topFollowedTickers: string[];
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

const viaProxy = async (url: string, what = "Earnings") => {
  const resp = await fetch(`${PROXY}${encodeURIComponent(url)}`);
  if (!resp.ok) throw new Error(`${what} request failed (${resp.status})`);
  return resp.json();
};

const pageUrl = (date: string, page: number) =>
  `https://finviz.com/api/calendar/earnings?dateFrom=${date}&dateTo=${date}${page > 1 ? `&page=${page}` : ""}`;

// Finviz uses 08:30 for before the open, 16:30 for after the close, and 12:00
// when the time (often the date too) is only an estimate.
const timeOfDay = (iso: string, estimate: boolean) => {
  const hm = String(iso).slice(11, 16);
  if (!hm || (estimate && hm === "12:00")) return "Other";
  if (hm < "09:30") return "PreMarket";
  if (hm >= "16:00") return "AfterHours";
  return "Other";
};

const mapRow = (r: any): NormalizedEarning => {
  const estimate = !!r?.isEarningDateEstimate;
  return {
    ticker: String(r?.ticker || ""),
    name: r?.company || r?.ticker || "",
    sector: r?.boxoverData?.industry || "",
    marketCap: num(r?.marketCap) * 1e6, // Finviz sends millions
    price: 0, // filled in from live quotes below
    change: { percent: 0, amount: 0 },
    earning: {
      isConfirm: !estimate,
      reportOnTimeOfDay: timeOfDay(r?.earningsDate, estimate),
      value: num(r?.epsEstimate),
      lastYearValue: 0,
      fiscalPeriod: 0,
      fiscalYear: 0,
      salesEstimate: num(r?.salesEstimate) * 1e6, // millions → dollars
      salesActual: numOrNull(r?.salesActual) === null ? null : num(r?.salesActual) * 1e6,
      lowEstimateEps: 0,
      highEstimateEps: 0,
      reportedEPS: numOrNull(r?.epsActual),
    },
    analystRatings: {
      consensus: { id: "", buy: 0, sell: 0, hold: 0, total: 0, priceTarget: { value: 0 } },
    },
    smartScore: { value: 0 },
  };
};

/** Add live price / daily change. Failures are ignored (price stays 0 and is hidden). */
const addQuotes = async (rows: NormalizedEarning[]) => {
  const tickers = [...new Set(rows.map((r) => r.ticker).filter(Boolean))];
  const chunks: string[][] = [];
  for (let i = 0; i < tickers.length; i += 50) chunks.push(tickers.slice(i, i + 50));

  const results = await Promise.allSettled(
    chunks.map((c) => viaProxy(QUOTES_API + c.map(encodeURIComponent).join("%2C"), "Quotes"))
  );
  const quotes = new Map(
    results
      .flatMap((r) => (r.status === "fulfilled" ? normalizeTipranksQuotes(r.value) : []))
      .map((q) => [q.symbol, q])
  );

  for (const row of rows) {
    const q = quotes.get(row.ticker);
    if (!q) continue;
    row.price = q.price;
    // The UI expects a fraction (0.012 = 1.2%); quotes come in percent.
    row.change = { percent: q.changesPercentage / 100, amount: q.change };
    row.extended = q.extended;
  }
  return rows;
};

/** Every company reporting on `date` (all pages), raw Finviz rows. Throws on failure. */
const fetchDayRaw = async (date: string): Promise<any[]> => {
  const first = await viaProxy(pageUrl(date, 1));
  if (!first || !Array.isArray(first.items)) throw new Error("Earnings calendar sent an unexpected answer");
  const pages = Math.min(MAX_PAGES, num(first.totalPages) || 1);
  setCount(date, num(first.totalItemsCount) || first.items.length);
  if (pages <= 1) return first.items;
  const rest = await Promise.all(
    Array.from({ length: pages - 1 }, (_, i) => viaProxy(pageUrl(date, i + 2)).then((j) => j?.items || []))
  );
  return [first.items, ...rest].flat();
};

/** Companies reporting on `date` (YYYY-MM-DD), with live prices. Throws on failure. */
export const fetchEarningsDay = async (date: string): Promise<NormalizedEarning[]> => {
  const rows = (await fetchDayRaw(date)).map(mapRow).filter((r) => r.ticker);
  return addQuotes(rows);
};

/** Old name kept for existing callers: like fetchEarningsDay, but returns [] on failure. */
export const fetchPerplexityEarnings = async (date: string): Promise<NormalizedEarning[]> => {
  try {
    return await fetchEarningsDay(date);
  } catch (e) {
    console.error("Earnings fetch failed", e);
    return [];
  }
};

/** Just the tickers reporting on `date` (no quotes). */
export const fetchEarningsTickers = async (date: string): Promise<string[]> => {
  try {
    return (await fetchDayRaw(date)).map((r: any) => String(r?.ticker || "")).filter(Boolean);
  } catch {
    return [];
  }
};

// Day counts for the date strip: one small request per day, kept for 6 hours
// so reloading the page doesn't spend the proxy's daily request budget again.
const COUNT_KEY = "wc_earnings_counts_v1";
const COUNT_TTL = 6 * 60 * 60 * 1000;
type CountCache = Record<string, { n: number; at: number }>;
const readCounts = (): CountCache => {
  try {
    return JSON.parse(localStorage.getItem(COUNT_KEY) || "{}");
  } catch {
    return {};
  }
};
const setCount = (date: string, n: number) => {
  try {
    const c = readCounts();
    c[date] = { n, at: Date.now() };
    for (const k of Object.keys(c)) if (Date.now() - c[k].at > COUNT_TTL) delete c[k];
    localStorage.setItem(COUNT_KEY, JSON.stringify(c));
  } catch {
    /* storage full or blocked: counts just aren't cached */
  }
};

/** Number of companies reporting on each of `dates`. Days that fail are left out. */
export const fetchEarningsCounts = async (dates: string[]): Promise<EarningsCalendarDay[]> => {
  const cache = readCounts();
  const out = await Promise.all(
    dates.map(async (date): Promise<EarningsCalendarDay | null> => {
      const hit = cache[date];
      if (hit && Date.now() - hit.at < COUNT_TTL) return { date, count: hit.n, topFollowedTickers: [] };
      try {
        const j = await viaProxy(pageUrl(date, 1));
        const n = num(j?.totalItemsCount);
        setCount(date, n);
        return { date, count: n, topFollowedTickers: [] };
      } catch {
        return null;
      }
    })
  );
  return out.filter((d): d is EarningsCalendarDay => !!d);
};
