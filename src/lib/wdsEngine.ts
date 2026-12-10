// Weekly Dip Scalp (BASE v2) engine. Pure functions, no imports. Used by BOTH the edge function and the page. Do not change the rules.
export type Book = "ETF" | "stock";
export interface Bar { d: string; o: number; h: number; l: number; c: number }
export interface Row extends Bar { ibs: number | null; atr: number; sma200: number | null; rsi2: number | null; wk: number | null }
export interface SymState { symbol: string; book: Book; rows: Row[] }
export interface Trade { symbol: string; book: Book; bought: string; buy: number; atr: number; target: number; stop: number; days: number; sold: string | null; sell: number; result: string; ret: number }
export interface Candidate { symbol: string; book: Book; price: number; ibs: number; rsi2: number; wk: number; atr: number; limit: number; qualifies: boolean }
export interface Option extends Candidate { group: "sp500" | "other"; tradable: boolean }

export const R = { ibsEtf: 0.10, ibsStock: 0.05, wkMax: 15, perDay: 2, slots: 8, tp: 0.15, sl: 7, maxDays: 20, bdDays: 10, bdAtr: 2, bdLook: 3, volTarget: 0.0225, lo: 0.5, hi: 1.5, comm: 0.014, watchIbs: 0.20, watchPerBook: 5 };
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
// Monday of the date's week, as YYYY-MM-DD
function weekOf(d: string): string { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); }

/** Indicators for one symbol. Give ~2 years of daily bars, oldest first, split-adjusted. */
export function indicators(bars: Bar[]): Row[] {
  const c = bars.map(b => b.c), r = rsi2Of(c);
  const weeks: string[] = [], wClose: number[] = [], wIdx: number[] = [];
  bars.forEach(b => { const w = weekOf(b.d); if (weeks[weeks.length - 1] !== w) { weeks.push(w); wClose.push(b.c); } else wClose[wClose.length - 1] = b.c; wIdx.push(weeks.length - 1); });
  const wr = rsi2Of(wClose);
  let atr = 0, sum = 0;
  return bars.map((b, i) => {
    const tr = i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - c[i - 1]), Math.abs(b.l - c[i - 1]));
    atr = i === 0 ? tr : atr + (tr - atr) / 14;
    sum += b.c; if (i >= 200) sum -= c[i - 200];
    return { ...b, ibs: b.h > b.l ? (b.c - b.l) / (b.h - b.l) : null, atr, sma200: i >= 199 ? sum / 200 : null, rsi2: r[i], wk: wIdx[i] > 0 ? wr[wIdx[i] - 1] : null };
  });
}

const ibsLim = (b: Book) => b === "ETF" ? R.ibsEtf : R.ibsStock;
function eligible(r: Row, book: Book) { return r.wk !== null && r.wk < R.wkMax && r.sma200 !== null && r.rsi2 !== null && r.ibs !== null && (book === "ETF" || r.c > r.sma200); }
const isSetup = (r: Row, book: Book) => eligible(r, book) && (r.ibs as number) < ibsLim(book);

/** Shares for one position. freeCash = account minus everything already invested. */
export function shares(account: number, price: number, atr: number, freeCash: number): number {
  if (!(account > 0 && price > 0 && atr > 0)) return 0;
  const mult = Math.min(R.hi, Math.max(R.lo, R.volTarget / (atr / price)));
  return Math.max(0, Math.floor(Math.min(account / R.slots * mult, freeCash) / price));
}
export const exits = (entry: number, atr: number) => ({ target: entry + R.tp * atr, stop: entry - R.sl * atr });

/** What to do with a position you really hold. rows = that symbol's recent rows; buyDate = YYYY-MM-DD. */
export function positionStatus(rows: Row[], buyDate: string, entry: number, atr: number) {
  const after = rows.filter(r => r.d > buyDate), days = after.length, e = exits(entry, atr), last = after[after.length - 1];
  let action = "Hold";
  const hit = after.find(r => r.l <= e.stop || r.h >= e.target);
  if (hit) action = hit.l <= e.stop ? "Stop reached: check your order" : "Target reached: check your order";
  else if (last && days >= R.bdDays && last.c < entry - R.bdAtr * atr && last.c < Math.min(...rows.slice(-R.bdLook - 1, -1).map(r => r.l))) action = "Sell at the close: breakdown exit";
  else if (days >= R.maxDays) action = "Sell at the close: day 20";
  return { ...e, days, price: last?.c ?? entry, action };
}

/** Whole scan. states = every symbol's recent rows (about 45 sessions). preliminary = today's bar isn't final yet.
 *  others = stocks outside the S&P 500: shown as options only, never traded or logged. */
export function runScan(states: SymState[], preliminary: boolean, others: SymState[] = []) {
  const spy = states.find(s => s.symbol === "SPY"); if (!spy) throw new Error("SPY is missing");
  const sessions = spy.rows.map(r => r.d), session = sessions[sessions.length - 1];
  const by = new Map(states.map(s => [s.symbol, new Map(s.rows.map((r, i) => [r.d, i]))]));
  const st = new Map(states.map(s => [s.symbol, s]));
  const open = new Map<string, Trade>(), trades: Trade[] = [];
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
      if (b.o >= p.target) { px = b.o; why = "Target (opened above)"; }
      else if (b.o <= p.stop) { px = b.o; why = "Stop (opened below)"; }
      else if (b.l <= p.stop) { px = p.stop; why = "Stop"; }
      else if (b.h >= p.target) { px = p.target; why = "Target"; }
      else if (p.days >= R.bdDays && b.c < p.buy - R.bdAtr * p.atr && b.c < Math.min(...rows.slice(Math.max(0, i - R.bdLook), i).map(r => r.l))) { px = b.c; why = "Breakdown exit"; }
      else if (p.days >= R.maxDays) { px = b.c; why = "Time limit"; }
      if (px !== null) { trades.push({ ...p, sold: d, sell: px, result: why, ret: px / p.buy - 1 }); open.delete(sym); gone.add(sym); }
    }
    for (const x of picks(d, s => open.has(s) || gone.has(s))) {
      if (open.size >= R.slots) break;
      const e = exits(x.r.c, x.r.atr);
      open.set(x.symbol, { symbol: x.symbol, book: x.book, bought: d, buy: x.r.c, atr: x.r.atr, ...e, days: 0, sold: null, sell: x.r.c, result: "Open", ret: 0 });
    }
  }
  const openNow = [...open.values()].map(p => { const rows = st.get(p.symbol)!.rows, c = rows[rows.length - 1].c; return { ...p, sell: c, ret: c / p.buy - 1 }; });
  const today = states.flatMap(s => { const r = s.rows[s.rows.length - 1]; return r && r.d === session && eligible(r, s.book) ? [{ symbol: s.symbol, book: s.book, r }] : []; });
  const toC = (x: { symbol: string; book: Book; r: Row }): Candidate => ({ symbol: x.symbol, book: x.book, price: x.r.c, ibs: x.r.ibs!, rsi2: x.r.rsi2!, wk: x.r.wk!, atr: x.r.atr, limit: Math.floor((x.r.l + ibsLim(x.book) * (x.r.h - x.r.l)) * 100) / 100, qualifies: x.r.ibs! < ibsLim(x.book) });
  const watch = today.filter(x => x.r.ibs! < R.watchIbs).map(toC).sort(cmp);
  const candidates = (["ETF", "stock"] as Book[]).flatMap(b => watch.filter(x => x.book === b).slice(0, R.watchPerBook)).sort(cmp);
  // everything worth seeing: S&P 500 and ETFs first, then other stocks; highest price first inside each group
  const tradable = new Set(candidates.map(x => x.symbol));
  const more = others.flatMap(s => { const r = s.rows[s.rows.length - 1]; return r && r.d === session && r.c >= 5 && eligible(r, s.book) && r.ibs! < R.watchIbs ? [toC({ symbol: s.symbol, book: s.book, r })] : []; });
  const options: Option[] = [...watch.map(x => ({ ...x, group: "sp500" as const, tradable: tradable.has(x.symbol) })), ...more.map(x => ({ ...x, group: "other" as const, tradable: false }))]
    .sort((a, b) => (a.group === b.group ? b.price - a.price : a.group === "sp500" ? -1 : 1));
  return { session, preliminary, candidates, options, othersScanned: others.length, confirmed: preliminary ? [] : picks(session, () => false).map(toC), trades: trades.sort((a, b) => b.bought.localeCompare(a.bought)), open: openNow, eligibleThisWeek: today.length, scanned: states.length, stale: states.filter(s => s.rows[s.rows.length - 1]?.d !== session).map(s => s.symbol) };
}
