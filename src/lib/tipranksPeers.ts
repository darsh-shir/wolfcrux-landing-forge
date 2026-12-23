// Company profile, quote and peer list for one ticker.
//
// The old TipRanks "stock-similar" payload
// (www.tipranks.com/stocks/<sym>/stock-similar/payload.json) is gone (404 since
// Dec 2026). Finviz's stock page has the same facts: profile (sector, industry,
// country, exchange, description, website, employees), key stats and a "Peers"
// list. We read that page through the Cloudflare proxy, and take live prices
// for the stock and its peers from TipRanks GetQuotes, which still works.
// The exported names and shapes are unchanged so callers don't move.

import { normalizeTipranksQuotes, type NormalizedQuote } from "@/lib/tipranksQuote";

const PROXY_URL =
  "https://wolfcrux-market-proxy.pc-shiroiya25.workers.dev/?url=";
const QUOTES_API = "https://marketsv3.tipranks.com/api/quotes/GetQuotes?app_name=tr&v=2&tickers=";

export interface TipranksPeer {
  symbol: string;
  name: string;
  price: number;
  change: number;
  changesPercentage: number;
  marketCap: number;
  currency: string;
  exchange: string;
  image?: string;
}

export interface TipranksQuote {
  symbol: string;
  price: number;
  change: number;
  changesPercentage: number;
  dayLow: number;
  dayHigh: number;
  yearLow: number;
  yearHigh: number;
  open: number;
  previousClose: number;
  volume: number;
  avgVolume: number;
  marketCap: number;
  pe: number;
  eps: number;
  priceAvg50: number;
  priceAvg200: number;
  afterHoursPrice?: number;
  afterHoursChange?: number;
  afterHoursPercentChange?: number;
  isMarketOpen?: boolean;
}

export interface TipranksProfile {
  symbol: string;
  companyName: string;
  ceo: string;
  sector: string;
  industry: string;
  country: string;
  fullTimeEmployees: string;
  exchange: string;
  exchangeShortName: string;
  ipoDate: string;
  description: string;
  image?: string;
  website?: string;
  mktCap?: number;
}

export interface TipranksSimilarResult {
  profile: TipranksProfile | null;
  quote: TipranksQuote | null;
  peers: TipranksPeer[];
}

const EXCHANGES: Record<string, string> = { NASD: "NASDAQ", NYSE: "NYSE", AMEX: "AMEX", ARCA: "NYSE ARCA" };

/** "79.59B" → 79590000000; "2.02M" → 2020000; "-" → 0 */
const abbr = (t?: string | null): number => {
  const m = String(t ?? "").replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!m) return 0;
  const n = Number(m[0]);
  const unit = String(t).replace(/,/g, "").slice((m.index ?? 0) + m[0].length).trim().charAt(0).toUpperCase();
  return n * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 } as Record<string, number>)[unit] || n;
};

const parsePage = (html: string, sym: string) => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const ticker = doc.querySelector("h1[data-ticker]")?.getAttribute("data-ticker")?.toUpperCase();
  if (!ticker) return null;

  const stats: Record<string, string> = {};
  doc.querySelectorAll(".snapshot-td-label").forEach((label) => {
    const value = label.closest("td")?.nextElementSibling?.textContent;
    if (value != null) stats[(label.textContent || "").trim()] = value.trim().replace(/\s+/g, " ");
  });

  const cats = Array.from(doc.querySelectorAll("a.quote-header_category")).map((a) => ({
    href: a.getAttribute("href") || "",
    text: (a.textContent || "").trim(),
  }));
  const cat = (prefix: string) => cats.find((c) => c.href.includes(`f=${prefix}`))?.text || "";
  const companyLink = doc.querySelector(".quote-header_ticker-wrapper_company a");
  const peersHref =
    Array.from(doc.querySelectorAll("a")).find((a) => (a.textContent || "").trim() === "Peers")?.getAttribute("href") || "";
  const peerSyms = (decodeURIComponent(peersHref).match(/[?&]t=([^&]+)/)?.[1] || "")
    .split(",")
    .map((x) => x.trim().toUpperCase())
    .filter((x) => x && x !== ticker && x !== sym);
  const peerInfo = new Map<string, { name: string; cap: number }>();
  doc.querySelectorAll("[data-boxover-ticker]").forEach((el) => {
    const t = (el.getAttribute("data-boxover-ticker") || "").toUpperCase();
    if (t && !peerInfo.has(t))
      peerInfo.set(t, { name: el.getAttribute("data-boxover-company") || t, cap: abbr(el.getAttribute("data-boxover-value")) });
  });

  return {
    ticker,
    name: (companyLink?.textContent || "").trim(),
    website: companyLink?.getAttribute("href") || "",
    sector: cat("sec_"),
    industry: cat("industry_"),
    country: cat("geo_"),
    exchange: EXCHANGES[cat("exch_").toUpperCase()] || cat("exch_"),
    description: (doc.querySelector(".quote_profile-bio")?.textContent || "").trim(),
    stats,
    peerSyms,
    peerInfo,
  };
};

type LiveQuote = NormalizedQuote & { open?: number };

const fetchQuotes = async (syms: string[]): Promise<Map<string, LiveQuote>> => {
  if (!syms.length) return new Map();
  try {
    const res = await fetch(`${PROXY_URL}${encodeURIComponent(QUOTES_API + syms.map(encodeURIComponent).join("%2C"))}`);
    if (!res.ok) return new Map();
    const json = await res.json();
    const opens = new Map<string, number>(
      (Array.isArray(json?.quotes) ? json.quotes : []).map((x: any) => [String(x?.ticker || "").toUpperCase(), Number(x?.open) || 0])
    );
    return new Map(
      normalizeTipranksQuotes(json).map((q) => [q.symbol.toUpperCase(), { ...q, open: opens.get(q.symbol.toUpperCase()) }])
    );
  } catch {
    return new Map();
  }
};

/** Profile, quote and peers for one ticker. Throws with a short reason on failure. */
export async function fetchTipranksSimilar(
  symbol: string
): Promise<TipranksSimilarResult> {
  const sym = symbol.trim().toUpperCase();
  if (!sym) return { profile: null, quote: null, peers: [] };
  const target = `https://finviz.com/quote.ashx?t=${encodeURIComponent(sym)}&p=d`;
  const res = await fetch(`${PROXY_URL}${encodeURIComponent(target)}`);
  if (res.status === 404) throw new Error("Unknown symbol");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const page = parsePage(await res.text(), sym);
  if (!page) throw new Error("Unknown symbol");

  const quotes = await fetchQuotes([page.ticker, ...page.peerSyms]);
  const st = page.stats;
  const q = quotes.get(page.ticker);
  const price = q?.price || abbr(st["Price"]);
  const prevClose = abbr(st["Prev Close"]);
  const change = q ? q.change : prevClose ? price - prevClose : 0;
  const pct = q ? q.changesPercentage : abbr(st["Change %"]);
  const sma = (k: string) => {
    const p = abbr(st[k]); // Finviz shows distance from the average, e.g. "-7.74%"
    return st[k] && price ? price / (1 + p / 100) : 0;
  };
  const marketCap = abbr(st["Market Cap"]);

  const quote: TipranksQuote = {
    symbol: page.ticker,
    price,
    change,
    changesPercentage: pct,
    dayLow: q?.dayLow ?? 0,
    dayHigh: q?.dayHigh ?? 0,
    yearLow: abbr(st["52W Low"]),
    yearHigh: abbr(st["52W High"]),
    open: q?.open ?? 0,
    previousClose: prevClose || price - change,
    volume: q?.volume ?? abbr(st["Volume"]),
    avgVolume: abbr(st["Avg Volume"]),
    marketCap: q?.marketCap || marketCap,
    pe: abbr(st["P/E"]),
    eps: abbr(st["EPS (ttm)"]),
    priceAvg50: sma("SMA50"),
    priceAvg200: sma("SMA200"),
    afterHoursPrice: q?.extended?.price,
    afterHoursChange: q?.extended?.change,
    afterHoursPercentChange: q?.extended?.changesPercentage,
    isMarketOpen: q ? q.session === "regular" : undefined,
  };

  const profile: TipranksProfile = {
    symbol: page.ticker,
    companyName: page.name || q?.name || page.ticker,
    ceo: "",
    sector: page.sector,
    industry: page.industry,
    country: page.country === "USA" ? "United States" : page.country,
    fullTimeEmployees: abbr(st["Employees"]) ? String(abbr(st["Employees"])) : "",
    exchange: page.exchange,
    exchangeShortName: page.exchange,
    ipoDate: st["IPO"] && st["IPO"] !== "-" ? st["IPO"] : "",
    description: page.description,
    website: page.website,
    mktCap: marketCap || undefined,
  };

  const peers: TipranksPeer[] = page.peerSyms.map((p) => {
    const pq = quotes.get(p);
    const info = page.peerInfo.get(p);
    return {
      symbol: p,
      name: pq?.name || info?.name || p,
      price: pq?.price ?? 0,
      change: pq?.change ?? 0,
      changesPercentage: pq?.changesPercentage ?? 0,
      marketCap: pq?.marketCap || info?.cap || 0,
      currency: "USD",
      exchange: "",
    };
  });
  peers.sort((a, b) => (b.marketCap || 0) - (a.marketCap || 0));

  return { profile, quote, peers };
}
