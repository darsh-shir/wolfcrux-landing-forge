// Supabase edge function "wds-scan" (WDS + Connors RSI + Big Drop, 2026-12-15). POST {mode:"batch",offset} | {mode:"finish"} | {mode:"weekly",offset} | {mode:"auto"} (cron).
import { createClient } from "npm:@supabase/supabase-js@2";
import { indicators, runScan, ETFS, R, type Bar, type SymState } from "../_shared/wdsEngine.ts";
import { STOCKS } from "../_shared/wdsUniverse.ts";
const ALL = [...ETFS, ...STOCKS.filter((s) => !ETFS.includes(s))], SIZE = 65, KEEP = 60;
const URL_ = Deno.env.get("SUPABASE_URL")!, SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, CRON = Deno.env.get("WDS_CRON_SECRET") ?? "";
const db = createClient(URL_, SERVICE);
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret" };
const reply = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });
const ny = () => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(new Date()).map((x) => [x.type, x.value])); return { date: `${p.year}-${p.month}-${p.day}`, hm: +p.hour * 100 + +p.minute, weekend: p.weekday === "Sat" || p.weekday === "Sun" }; };

async function bars(sym: string): Promise<(Bar & { v: number })[]> {
  for (const host of ["query1", "query2"]) {
    const r = await fetch(`https://${host}.finance.yahoo.com/v8/finance/chart/${sym}?range=2y&interval=1d`, { headers: { "User-Agent": "Mozilla/5.0" } }).catch(() => null);
    if (!r?.ok) { await r?.body?.cancel(); continue; }
    const x = (await r.json())?.chart?.result?.[0], q = x?.indicators?.quote?.[0]; if (!x?.timestamp || !q) continue;
    const m = new Map<string, Bar & { v: number }>();
    x.timestamp.forEach((t: number, i: number) => { const o = q.open[i], h = q.high[i], l = q.low[i], c = q.close[i]; if (o == null || h == null || l == null || c == null) return; const d = new Date((t + x.meta.gmtoffset) * 1000).toISOString().slice(0, 10); m.set(d, { d, o, h, l, c, v: q.volume?.[i] ?? 0 }); });
    return [...m.values()].sort((a, b) => a.d.localeCompare(b.d));
  }
  return [];
}
// Every other US stock. Last week's RSI(2) is fixed all week, so one weekly pass finds the few that can signal; only those join the daily scans.
async function others(all: boolean): Promise<string[]> {
  const out: string[] = [];
  for (let a = 0; ; a += 1000) { let q = db.from("wds_extra").select("symbol"); if (!all) q = q.eq("eligible", true); const { data, error } = await q.order("symbol").range(a, a + 999); if (error) throw error; out.push(...data.map((x: { symbol: string }) => x.symbol)); if (data.length < 1000) return out.filter((s) => !ALL.includes(s)); }
}
async function weekly(offset: number) {
  const list = await others(true), syms = list.slice(offset, offset + SIZE), rows: unknown[] = []; let k = 0; const weekend = ny().weekend;
  await Promise.all(Array.from({ length: 10 }, async () => { while (k < syms.length) { const s = syms[k++], b = await bars(s); if (b.length < 220) continue;
    const last = b[b.length - 1], dv = b.slice(-60).map((x) => x.c * x.v).sort((x, y) => x - y)[30], adv = b.slice(-50).reduce((t, x) => t + x.v, 0) / Math.min(50, b.length); let x: Bar[] = b;
    if (weekend) { const n = new Date(last.d + "T00:00:00Z"); n.setUTCDate(n.getUTCDate() + 8 - (n.getUTCDay() || 7)); x = [...b, { ...last, d: n.toISOString().slice(0, 10) }]; }
    const r = indicators(x).at(-1)!; rows.push({ symbol: s, eligible: r.wk !== null && r.wk < 15 && r.sma200 !== null && last.c > r.sma200 * 0.97 && last.c >= 5 && dv >= 1e6 && adv >= R.minAdv, checked_at: new Date().toISOString() }); } }));
  if (rows.length) { const { error } = await db.from("wds_extra").upsert(rows); if (error) throw error; }
  const next = offset + SIZE; return { next: next < list.length ? next : null, total: list.length, loaded: rows.length };
}
async function batch(offset: number) {
  const list = [...ALL, ...await others(false)];
  const syms = list.slice(offset, offset + SIZE), rows: unknown[] = [], failed: string[] = []; let k = 0;
  await Promise.all(Array.from({ length: 10 }, async () => { while (k < syms.length) { const s = syms[k++], b = await bars(s); if (b.length < 220) { failed.push(s); continue; } rows.push({ symbol: s, book: ETFS.includes(s) ? "ETF" : "stock", rows: indicators(b).slice(-KEEP), updated_at: new Date().toISOString() }); } }));
  if (rows.length) { const { error } = await db.from("wds_state").upsert(rows); if (error) throw error; }
  const next = offset + SIZE; return { next: next < list.length ? next : null, total: list.length, failed };
}
async function finish() {
  const since = new Date(Date.now() - 30 * 60e3).toISOString(), st: SymState[] = [];
  for (let a = 0; ; a += 200) { const { data, error } = await db.from("wds_state").select("symbol,book,rows").gte("updated_at", since).order("symbol").range(a, a + 199); if (error) throw error; st.push(...(data as SymState[])); if (data.length < 200) break; }
  const main = st.filter((s) => ALL.includes(s.symbol)), extra = st.filter((s) => !ALL.includes(s.symbol));
  if (main.length < ALL.length * 0.9) throw new Error(`Only ${main.length} of ${ALL.length} symbols loaded, so no signals were produced. Try again.`);
  const t = ny(), last = st.find((s) => s.symbol === "SPY")?.rows.at(-1)?.d, prelim = last === t.date && t.hm < 1615, res = runScan(main, prelim, extra);
  const w = await db.from("wds_scan").upsert({ id: 1, result: res, scanned_at: new Date().toISOString() }); if (w.error) throw w.error;
  const add = res.trades.filter((x) => x.bought > "2026-11-27").map((x) => ({ symbol: x.symbol, book: x.kind === "WDS" ? x.book : x.kind, bought: x.bought, buy_price: x.buy, atr: x.atr, sold: x.sold, sell_price: x.sell, days: x.days, net_return: x.ret - 0.0006, exit_reason: x.result, source: "model" }));
  if (add.length) { const h = await db.from("wds_history").upsert(add, { onConflict: "symbol,bought", ignoreDuplicates: true }); if (h.error) throw h.error; }
  return res;
}
async function allowed(req: Request) {
  if (CRON && req.headers.get("x-cron-secret") === CRON) return "cron";
  const jwt = (req.headers.get("authorization") ?? "").replace("Bearer ", ""); const { data } = await db.auth.getUser(jwt); if (!data.user) return null;
  const a = await db.from("wds_access").select("user_id").eq("user_id", data.user.id).maybeSingle(); return a.data ? "user" : null;
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const who = await allowed(req); if (!who) return reply({ error: "Not allowed" }, 403);
    const { mode, offset } = await req.json(), off = Number.isInteger(offset) && offset >= 0 ? offset : 0;
    if (mode === "batch") return reply(await batch(off));
    if (mode === "weekly" && who === "user") return reply(await weekly(off));
    if (mode === "finish") return reply(await finish());
    if ((mode === "auto" || mode === "weekly") && who === "cron") {
      const t = ny(); if (mode === "auto" && off === 0 && (t.weekend || !((t.hm >= 1525 && t.hm <= 1545) || (t.hm >= 1615 && t.hm <= 1645)))) return reply({ skipped: true });
      const job = (async () => { const b = mode === "weekly" ? await weekly(off) : await batch(off); if (b.next === null) { if (mode === "auto") await finish(); } else await fetch(`${URL_}/functions/v1/wds-scan`, { method: "POST", headers: { "Content-Type": "application/json", "x-cron-secret": CRON }, body: JSON.stringify({ mode, offset: b.next }) }); })().catch((e) => console.error("wds auto", e));
      // @ts-ignore EdgeRuntime exists on Supabase
      EdgeRuntime.waitUntil(job); return reply({ started: off });
    }
    return reply({ error: "Unknown mode" }, 400);
  } catch (e) { return reply({ error: e instanceof Error ? e.message : JSON.stringify(e) }, 500); }
});
