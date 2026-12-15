// Weekly Dip Scalp (BASE v2) + Connors RSI + Big Drop engine. Pure functions, no imports. Used by BOTH the edge function and the page. Do not change the rules.
// Connors RSI (added 2026-12-15, optimised: streak RSI(3), +0.3 ATR, 5 days): signal = Connors RSI < 10 at the close (S&P 500 stocks and ETFs, price > $5, > $20M traded that day or an ETF).
// Next session: DAY limit buy 6% below the signal close (fill = lower of the open and the limit). Sell limit at fill + 0.3 x ATR; if not sold
// by the close of day 5, sell at the close. No stop. It shares the 8 slots with WDS and fills during the day, so it takes free slots first.
export type Book = "ETF" | "stock";
export interface Bar { d: string; o: number; h: number; l: number; c: number; v?: number }
// adv = average daily volume (shares) over the last 50 sessions, null if no volume data
// Big Drop (added 2026-12-15, ADDON_HUNT_ROUND1.md): signal = closed more than 5% below the previous close and above the 200-day SMA (same universe and
// liquidity as Connors). Next session: DAY limit buy 4% below the signal close. Sell limit at fill + 0.2 x ATR; else sell at the close of day 10. No stop.
// Limit orders for a session: Connors first (lowest Connors RSI), then Big Drop (lowest RSI(2)); one order per stock (Connors wins).
// crsi = Connors RSI (0-100), null until 101 bars of history
export interface Row extends Bar { ibs: number | null; atr: number; sma200: number | null; rsi2: number | null; wk: number | null; adv: number | null; crsi: number | null }
export interface SymState { symbol: string; book: Book; rows: Row[] }
// target = sell target for the NEXT session (rises with interest); interest = $ per share paid so far; ret is AFTER interest
export type Kind = "WDS" | "Connors" | "BigDrop";
// maxDays: Connors/BigDrop time limit (sell at that day's close)
export interface Trade { kind: Kind; maxDays?: number; symbol: string; book: Book; bought: string; buy: number; atr: number; target: number; stop: number; days: number; sold: string | null; sell: number; result: string; ret: number; interest: number }
// target / stop: for a buy at `price` today (target includes the first night's interest)
export interface Candidate { symbol: string; book: Book; price: number; ibs: number; rsi2: number; wk: number; atr: number; limit: number; qualifies: boolean; adv: number | null; target: number; stop: number }
export interface Option extends Candidate { group: "sp500" | "other"; tradable: boolean }
// Connors RSI limit buy for a session. place = true while slots are free (lowest Connors RSI first); target assumes a fill at the limit.
// kind: "Connors" or "BigDrop"; move = the signal day's % change (e.g. -0.062); maxDays = sell at the close of this day if the target isn't hit.
export interface ConnorsOrder { kind: Kind; symbol: string; book: Book; crsi: number | null; rsi2: number | null; move: number; close: number; limit: number; atr: number; target: number; maxDays: number; place: boolean }

export const R = { ibsEtf: 0.10, ibsStock: 0.05, wkMax: 15, perDay: 2, slots: 8, tp: 0.15, sl: 7, maxDays: 20, bdDays: 10, bdAtr: 2, bdLook: 3, volTarget: 0.0225, lo: 0.5, hi: 1.5, comm: 0.014, minAdv: 500_000, interestMonth: 0.015, watchIbs: 0.20, watchPerBook: 5,
  crMax: 10, crLimit: 0.06, crTp: 0.3, crDays: 5, crMinPx: 5, crMinDollars: 20_000_000,
  crSpyMax: 30,
  bgDrop: 0.05, bgLimit: 0.04, bgTp: 0.2, bgDays: 10 };   // market filter: Connors signals only when SPY daily RSI(2) < crSpyMax (30 = on, 100 = off). ON since 2026-12-15
export const ETFS = ["SPY","QQQ","IWM","DIA","XLF","XLK","XLE","XLV","XLY","XLP","XLI","XLB","XLU","XLRE","XLC","SMH","XBI","XHB","XRT","KRE"];

function rsi2Of(c: number[]): (number | null)[] {
  let u = 0, dn = 0;
  return c.map((x, i) => {
    if (i === 0) return null;
    const ch = x - c[i - 1], up = Math.max(ch, 0), d = Math.max(-ch, 0);
    if (i === 1) { u = up; dn = d; } else { u = (u + up) / 2; dn = (dn + d) / 2; }
    return dn === 0 ? (u === 0 ? null : 100) : 100 - 100 / (1 + u / dn);
  });
}
// Wilder RSI of any series, seeded with the first change (same as pandas ewm(alpha=1/n, adjust=False))
function rsiOf(c: number[], n: number): (number | null)[] {
  let u = 0, dn = 0;
  return c.map((x, i) => {
    if (i === 0) return null;
    const ch = x - c[i - 1], up = Math.max(ch, 0), d = Math.max(-ch, 0);
    if (i === 1) { u = up; dn = d; } else { u += (up - u) / n; dn += (d - dn) / n; }
    return dn === 0 ? (u === 0 ? null : 100) : 100 - 100 / (1 + u / dn);
  });
}
/** Connors RSI = (RSI(3) of price + RSI(3) of the up/down streak + percent rank of today's 1-day change among the previous 100) / 3 */
function crsiOf(c: number[]): (number | null)[] {
  const st: number[] = [0];
  for (let i = 1; i < c.length; i++) { const p = st[i - 1]; st.push(c[i] > c[i - 1] ? (p > 0 ? p + 1 : 1) : c[i] < c[i - 1] ? (p < 0 ? p - 1 : -1) : 0); }
  const r3 = rsiOf(c, 3), rs = rsiOf(st, 3), ch = c.map((x, i) => (i === 0 ? NaN : x / c[i - 1] - 1));
  return c.map((_, i) => {
    if (i < 101 || r3[i] === null || rs[i] === null) return null;
    let k = 0; for (let j = i - 100; j < i; j++) if (ch[j] < ch[i]) k++;
    return ((r3[i] as number) + (rs[i] as number) + k) / 3;
  });
}
// Monday of the date's week, as YYYY-MM-DD
function weekOf(d: string): string { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); }

/** Indicators for one symbol. Give ~2 years of daily bars, oldest first, split-adjusted. */
export function indicators(bars: Bar[]): Row[] {
  const c = bars.map(b => b.c), r = rsi2Of(c), cr = crsiOf(c);
  const weeks: string[] = [], wClose: number[] = [], wIdx: number[] = [];
  bars.forEach(b => { const w = weekOf(b.d); if (weeks[weeks.length - 1] !== w) { weeks.push(w); wClose.push(b.c); } else wClose[wClose.length - 1] = b.c; wIdx.push(weeks.length - 1); });
  const wr = rsi2Of(wClose);
  let atr = 0, sum = 0, vs = 0, vn = 0;
  const V = bars.map(b => (b.v ?? 0));
  return bars.map((b, i) => {
    vs += V[i]; if (i >= 50) vs -= V[i - 50]; vn = Math.min(i + 1, 50);
    const tr = i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - c[i - 1]), Math.abs(b.l - c[i - 1]));
    atr = i === 0 ? tr : atr + (tr - atr) / 14;
    sum += b.c; if (i >= 200) sum -= c[i - 200];
    return { ...b, ibs: b.h > b.l ? (b.c - b.l) / (b.h - b.l) : null, atr, sma200: i >= 199 ? sum / 200 : null, rsi2: r[i], wk: wIdx[i] > 0 ? wr[wIdx[i] - 1] : null, adv: vs > 0 ? vs / vn : null, crsi: cr[i] };
  });
}

const ibsLim = (b: Book) => b === "ETF" ? R.ibsEtf : R.ibsStock;
/** Volume rule (2026-12-14): skip anything averaging under R.minAdv shares a day (rows without volume data are not blocked). */
const liquid = (r: Row) => r.adv === null || r.adv === undefined || r.adv >= R.minAdv;
function eligible(r: Row, book: Book) { return r.wk !== null && r.wk < R.wkMax && r.sma200 !== null && r.rsi2 !== null && r.ibs !== null && (book === "ETF" || r.c > r.sma200) && liquid(r); }
const isSetup = (r: Row, book: Book) => eligible(r, book) && (r.ibs as number) < ibsLim(book);

/** Connors RSI signal on a final daily bar (rows saved before 2026-12-15 have no crsi -> no signal). */
const crSignal = (r: Row, book: Book) => r.crsi !== null && r.crsi !== undefined && r.crsi < R.crMax && r.atr > 0 && r.c > R.crMinPx && (book === "ETF" || r.c * (r.v ?? 0) > R.crMinDollars);
/** Big Drop signal: needs the previous row (prev) for the day's % change. */
const bgSignal = (r: Row, prev: Row | undefined, book: Book) => !!prev && prev.c > 0 && r.c / prev.c - 1 < -R.bgDrop && r.sma200 !== null && r.c > r.sma200 && r.atr > 0 && r.c > R.crMinPx && (book === "ETF" || r.c * (r.v ?? 0) > R.crMinDollars);
/** Shares for one position. freeCash = account minus everything already invested. */
export function shares(account: number, price: number, atr: number, freeCash: number): number {
  if (!(account > 0 && price > 0 && atr > 0)) return 0;
  const mult = Math.min(R.hi, Math.max(R.lo, R.volTarget / (atr / price)));
  return Math.max(0, Math.floor(Math.min(account / R.slots * mult, freeCash) / price));
}
/** Interest (added 2026-12-14): the account pays R.interestMonth a month on shares held = /30 per calendar night (weekend = 3 nights).
 *  The sell target rises by entry x that rate every night, so a target exit still nets +0.15 ATR after interest. */
const DAY = 86400000;
export const nightsBetween = (from: string, to: string) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY);
/** Next weekday after d (holidays ignored): Friday -> Monday. */
export const nextSession = (d: string) => { const t = new Date(d + "T00:00:00Z"); do t.setUTCDate(t.getUTCDate() + 1); while (t.getUTCDay() === 0 || t.getUTCDay() === 6); return t.toISOString().slice(0, 10); };
export const interestPerShare = (entry: number, bought: string, d: string) => entry * R.interestMonth / 30 * nightsBetween(bought, d);
/** Sell target on session d for a position bought on `bought`. */
export const targetOn = (entry: number, atr: number, bought: string, d: string) => entry + R.tp * atr + interestPerShare(entry, bought, d);
/** Target / stop for the session after `bought` (pass bought = the buy date). */
export const exits = (entry: number, atr: number, bought?: string) => ({ target: bought ? targetOn(entry, atr, bought, nextSession(bought)) : entry + R.tp * atr, stop: entry - R.sl * atr });

/** What to do with a position you really hold. rows = that symbol's recent rows; buyDate = YYYY-MM-DD. */
export function positionStatus(rows: Row[], buyDate: string, entry: number, atr: number) {
  const after = rows.filter(r => r.d > buyDate), days = after.length, e = exits(entry, atr, buyDate), last = after[after.length - 1];
  let action = "Hold";
  const hit = after.find(r => r.l <= e.stop || r.h >= targetOn(entry, atr, buyDate, r.d));
  if (hit) action = hit.l <= e.stop ? "Stop reached: check your order" : "Target reached: check your order";
  else if (last && days >= R.bdDays && last.c < entry - R.bdAtr * atr && last.c < Math.min(...rows.slice(-R.bdLook - 1, -1).map(r => r.l))) action = "Sell at the close: breakdown exit";
  else if (days >= R.maxDays) action = "Sell at the close: day 20";
  const asOf = last?.d ?? buyDate;
  // target = sell limit for the next session; interest = $ per share paid so far
  return { ...e, target: targetOn(entry, atr, buyDate, nextSession(asOf)), interest: interestPerShare(entry, buyDate, asOf), days, price: last?.c ?? entry, action };
}

/** Connors RSI or Big Drop position you really hold: fixed sell limit (Connors entry + 0.3 ATR, Big Drop + 0.2 ATR), sell at the close of
 *  day 5 (Connors) or day 10 (Big Drop). No stop. kind defaults to Connors. */
export function connorsStatus(rows: Row[], buyDate: string, entry: number, atr: number, kind: Kind = "Connors") {
  const tp = kind === "BigDrop" ? R.bgTp : R.crTp, maxDays = kind === "BigDrop" ? R.bgDays : R.crDays;
  const after = rows.filter(r => r.d >= buyDate), days = after.filter(r => r.d > buyDate).length, target = entry + tp * atr, last = after[after.length - 1];
  let action = "Hold";
  if (after.some(r => r.d > buyDate ? r.h >= target : r.c >= target)) action = "Target reached: check your order";
  else if (days >= maxDays) action = `Sell at the close: day ${maxDays}`;
  const asOf = last?.d ?? buyDate;
  return { target, stop: null, interest: interestPerShare(entry, buyDate, asOf), days, maxDays, price: last?.c ?? entry, action };
}

/** Whole scan. states = every symbol's recent rows (about 45 sessions). preliminary = today's bar isn't final yet.
 *  others = stocks outside the S&P 500: shown as options only, never traded or logged. */
export function runScan(states: SymState[], preliminary: boolean, others: SymState[] = []) {
  const spy = states.find(s => s.symbol === "SPY"); if (!spy) throw new Error("SPY is missing");
  const sessions = spy.rows.map(r => r.d), session = sessions[sessions.length - 1];
  const by = new Map(states.map(s => [s.symbol, new Map(s.rows.map((r, i) => [r.d, i]))]));
  const st = new Map(states.map(s => [s.symbol, s]));
  const open = new Map<string, Trade>(), trades: Trade[] = [];
  type Lim = { kind: Kind; symbol: string; book: Book; r: Row; prev: Row | undefined; lim: number; tp: number; maxDays: number };
  let pend: Lim[] = [];                                    // Connors + Big Drop limit orders for the current session (from the previous close)
  const spyRsi = new Map(spy.rows.map(r => [r.d, r.rsi2 ?? 100]));
  const crPicks = (d: string) => (spyRsi.get(d) ?? 100) >= R.crSpyMax ? [] : states.flatMap(s => { const i = by.get(s.symbol)!.get(d); if (i === undefined) return []; const r = s.rows[i]; return crSignal(r, s.book) ? [{ symbol: s.symbol, book: s.book, r }] : []; })
    .sort((a, b) => (a.r.crsi as number) - (b.r.crsi as number) || a.symbol.localeCompare(b.symbol));
  const limPicks = (d: string): Lim[] => {
    const c: Lim[] = crPicks(d).map(x => ({ kind: "Connors", ...x, prev: undefined, lim: R.crLimit, tp: R.crTp, maxDays: R.crDays }));
    const inC = new Set(c.map(x => x.symbol));
    const b: Lim[] = states.flatMap(s => { const i = by.get(s.symbol)!.get(d); if (i === undefined || i === 0 || inC.has(s.symbol)) return []; const r = s.rows[i], prev = s.rows[i - 1];
      return bgSignal(r, prev, s.book) ? [{ kind: "BigDrop" as Kind, symbol: s.symbol, book: s.book, r, prev, lim: R.bgLimit, tp: R.bgTp, maxDays: R.bgDays }] : []; })
      .sort((x, y) => (x.r.rsi2 ?? 100) - (y.r.rsi2 ?? 100) || x.symbol.localeCompare(y.symbol));
    return [...c, ...b];
  };
  const cmp = (a: { rsi2: number; symbol: string }, b: { rsi2: number; symbol: string }) => a.rsi2 - b.rsi2 || a.symbol.localeCompare(b.symbol);
  const picks = (d: string, skip: (s: string) => boolean) => {
    const all = states.flatMap(s => { const i = by.get(s.symbol)!.get(d); if (i === undefined || skip(s.symbol)) return []; const r = s.rows[i]; return isSetup(r, s.book) ? [{ symbol: s.symbol, book: s.book, r, rsi2: r.rsi2 as number }] : []; }).sort(cmp);
    return (["ETF", "stock"] as Book[]).flatMap(b => all.filter(x => x.book === b).slice(0, R.perDay)).sort(cmp);
  };
  for (const d of sessions) {
    if (preliminary && d === session) break;            // today's bar can still change: never log it as a trade
    const gone = new Set<string>();
    for (const [sym, p] of [...open]) {
      const i = by.get(sym)!.get(d); if (i === undefined) continue;
      const rows = st.get(sym)!.rows, b = rows[i]; p.days++;
      let px: number | null = null, why = "";
      if (p.kind !== "WDS") {                              // Connors / Big Drop: fixed target, no stop, time limit
        if (b.h >= p.target) { px = Math.max(b.o, p.target); why = b.o >= p.target ? "Target (opened above)" : "Target"; }
        else if (p.days >= (p.maxDays ?? R.crDays)) { px = b.c; why = "Time limit"; }
        if (px !== null) { const it = interestPerShare(p.buy, p.bought, d); trades.push({ ...p, sold: d, sell: px, result: why, interest: it, ret: (px - it) / p.buy - 1 }); open.delete(sym); gone.add(sym); }
        continue;
      }
      p.target = targetOn(p.buy, p.atr, p.bought, d);      // target covers the interest paid so far
      if (b.o >= p.target) { px = b.o; why = "Target (opened above)"; }
      else if (b.o <= p.stop) { px = b.o; why = "Stop (opened below)"; }
      else if (b.l <= p.stop) { px = p.stop; why = "Stop"; }
      else if (b.h >= p.target) { px = p.target; why = "Target"; }
      else if (p.days >= R.bdDays && b.c < p.buy - R.bdAtr * p.atr && b.c < Math.min(...rows.slice(Math.max(0, i - R.bdLook), i).map(r => r.l))) { px = b.c; why = "Breakdown exit"; }
      else if (p.days >= R.maxDays) { px = b.c; why = "Time limit"; }
      if (px !== null) { const it = interestPerShare(p.buy, p.bought, d); trades.push({ ...p, sold: d, sell: px, result: why, interest: it, ret: (px - it) / p.buy - 1 }); open.delete(sym); gone.add(sym); }
    }
    for (const x of pend) {                                // Connors / Big Drop limit buys fill during the day, before the WDS close buys
      const i = by.get(x.symbol)!.get(d); if (i === undefined || open.has(x.symbol) || gone.has(x.symbol) || open.size >= R.slots) continue;
      const b = st.get(x.symbol)!.rows[i], lim = x.r.c * (1 - x.lim); if (b.l > lim) continue;
      const buy = Math.min(b.o, lim), target = buy + x.tp * x.r.atr;
      const t: Trade = { kind: x.kind, maxDays: x.maxDays, symbol: x.symbol, book: x.book, bought: d, buy, atr: x.r.atr, target, stop: 0, days: 0, sold: null, sell: b.c, result: "Open", ret: 0, interest: 0 };
      if (b.c >= target) { trades.push({ ...t, sold: d, sell: b.c, result: "Target (same day)", ret: b.c / buy - 1 }); gone.add(x.symbol); }
      else open.set(x.symbol, t);
    }
    pend = limPicks(d);
    for (const x of picks(d, s => open.has(s) || gone.has(s))) {
      if (open.size >= R.slots) break;
      const e = exits(x.r.c, x.r.atr, d);
      open.set(x.symbol, { kind: "WDS", symbol: x.symbol, book: x.book, bought: d, buy: x.r.c, atr: x.r.atr, ...e, days: 0, sold: null, sell: x.r.c, result: "Open", ret: 0, interest: 0 });
    }
  }
  const openNow = [...open.values()].map(p => { const rows = st.get(p.symbol)!.rows, last = rows[rows.length - 1], it = interestPerShare(p.buy, p.bought, last.d);
    return { ...p, sell: last.c, interest: it, ret: (last.c - it) / p.buy - 1, target: p.kind !== "WDS" ? p.target : targetOn(p.buy, p.atr, p.bought, nextSession(last.d)) }; });
  // Connors RSI orders. connorsActive = orders working in the CURRENT session (from the previous close; already placed this morning).
  // connorsNext = orders for the NEXT session from the latest close (preliminary until 4:00 pm). place = a slot is free for it now.
  const free = R.slots - openNow.length, held = new Set(openNow.map(p => p.symbol));
  const toO = (x: Lim, k: number): ConnorsOrder => { const limit = Math.floor(x.r.c * (1 - x.lim) * 100) / 100, i = by.get(x.symbol)!.get(x.r.d)!, prev = st.get(x.symbol)!.rows[i - 1];
    return { kind: x.kind, symbol: x.symbol, book: x.book, crsi: x.r.crsi ?? null, rsi2: x.r.rsi2 ?? null, move: prev ? x.r.c / prev.c - 1 : 0, close: x.r.c, limit, atr: x.r.atr, target: limit + x.tp * x.r.atr, maxDays: x.maxDays, place: k < free }; };
  // connorsNext / connorsActive hold BOTH Connors and Big Drop orders (see kind), Connors first.
  const connorsNext = limPicks(session).filter(x => !held.has(x.symbol)).map(toO);
  const connorsActive = preliminary ? pend.filter(x => !held.has(x.symbol)).map(toO) : [];
  const today = states.flatMap(s => { const r = s.rows[s.rows.length - 1]; return r && r.d === session && eligible(r, s.book) ? [{ symbol: s.symbol, book: s.book, r }] : []; });
  const toC = (x: { symbol: string; book: Book; r: Row }): Candidate => { const limit = Math.floor((x.r.l + ibsLim(x.book) * (x.r.h - x.r.l)) * 100) / 100, px = Math.min(x.r.c, limit);
    return { symbol: x.symbol, book: x.book, price: x.r.c, ibs: x.r.ibs!, rsi2: x.r.rsi2!, wk: x.r.wk!, atr: x.r.atr, limit, qualifies: x.r.ibs! < ibsLim(x.book), adv: x.r.adv ?? null, ...exits(px, x.r.atr, session) }; };
  const watch = today.filter(x => x.r.ibs! < R.watchIbs).map(toC).sort(cmp);
  const candidates = (["ETF", "stock"] as Book[]).flatMap(b => watch.filter(x => x.book === b).slice(0, R.watchPerBook)).sort(cmp);
  // everything worth seeing: S&P 500 and ETFs first, then other stocks; highest price first inside each group
  const tradable = new Set(candidates.map(x => x.symbol));
  const more = others.flatMap(s => { const r = s.rows[s.rows.length - 1]; return r && r.d === session && r.c >= 5 && eligible(r, s.book) && r.ibs! < R.watchIbs ? [toC({ symbol: s.symbol, book: s.book, r })] : []; });
  const options: Option[] = [...watch.map(x => ({ ...x, group: "sp500" as const, tradable: tradable.has(x.symbol) })), ...more.map(x => ({ ...x, group: "other" as const, tradable: false }))]
    .sort((a, b) => (a.group === b.group ? b.price - a.price : a.group === "sp500" ? -1 : 1));
  return { session, preliminary, candidates, options, othersScanned: others.length, confirmed: preliminary ? [] : picks(session, () => false).map(toC), connorsNext, connorsActive, freeSlots: free, trades: trades.sort((a, b) => b.bought.localeCompare(a.bought)), open: openNow, eligibleThisWeek: today.length, scanned: states.length, stale: states.filter(s => s.rows[s.rows.length - 1]?.d !== session).map(s => s.symbol) };
}
