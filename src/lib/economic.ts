// Economic calendar adapter (Finviz).
//
// TipRanks' calendar API (www.tipranks.com/api/economic-calendar/) now blocks
// our proxy (403 / 525 since Dec 2026). Finviz's calendar page loads
//   https://finviz.com/api/calendar/economic?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD
// which answers one week at a time (the week of dateFrom), US events only,
// with times in New York time. This maps its events to the shape the Economic
// tab and overview already use.

import { addDaysKey, nyDateKey, nyToUtcIso, weekdayOfKey } from "@/lib/marketDate";

const PROXY = "https://wolfcrux-market-proxy.pc-shiroiya25.workers.dev/?url=";

export interface EconomicEvent {
  id: number;
  event: string;
  description: string;
  category: string;
  country: string; // lower-case, e.g. "us"
  /** 1 = low, 2 = medium, 3 = high */
  impact: number;
  /** ISO time in UTC */
  time: string;
  actual: string | null;
  forecast: string | null;
  prev: string | null;
  unit: string | null;
  currency: string;
  eventSlug: string;
  ticker: string;
}

const raw = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));

const mapEvent = (e: any): EconomicEvent | null => {
  if (!e?.event || !e?.date) return null;
  const time = nyToUtcIso(String(e.date));
  if (!time) return null;
  return {
    id: Number(e.calendarId) || 0,
    event: String(e.event),
    description: e.reference ? `For ${e.reference}` : "",
    category: e.category || "",
    country: "us",
    impact: Math.min(3, Math.max(1, Number(e.importance) || 1)),
    time,
    actual: raw(e.actual),
    forecast: raw(e.forecast ?? e.teforecast),
    prev: raw(e.previous),
    unit: null,
    currency: "USD",
    eventSlug: "",
    ticker: e.ticker || "",
  };
};

const fetchWeek = async (monday: string): Promise<EconomicEvent[]> => {
  const target = `https://finviz.com/api/calendar/economic?dateFrom=${monday}&dateTo=${addDaysKey(monday, 6)}`;
  const resp = await fetch(`${PROXY}${encodeURIComponent(target)}`);
  if (!resp.ok) throw new Error(`Economic calendar request failed (${resp.status})`);
  const json = await resp.json();
  if (!Array.isArray(json)) throw new Error("Economic calendar sent an unexpected answer");
  return json.map(mapEvent).filter((e: EconomicEvent | null): e is EconomicEvent => !!e);
};

/** US economic events from `daysBack` days ago to `daysAhead` days ahead. */
export const fetchEconomicEvents = async (daysBack = 7, daysAhead = 21): Promise<EconomicEvent[]> => {
  const today = nyDateKey();
  const from = addDaysKey(today, -daysBack);
  const to = addDaysKey(today, daysAhead);
  let monday = addDaysKey(from, -((weekdayOfKey(from) + 6) % 7));
  const weeks: string[] = [];
  while (monday <= to) {
    weeks.push(monday);
    monday = addDaysKey(monday, 7);
  }
  const results = await Promise.allSettled(weeks.map(fetchWeek));
  const ok = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  // Only give up when every week failed; a missing week is better than no calendar.
  if (!ok.length && failed) throw failed.reason;
  const byId = new Map<number | string, EconomicEvent>();
  for (const e of ok) byId.set(e.id || `${e.time}|${e.event}`, e);
  return [...byId.values()].sort((a, b) => a.time.localeCompare(b.time));
};
