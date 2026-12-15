import { useCallback, useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { usePageMeta } from "@/hooks/usePageMeta";
import Navigation from "@/components/Navigation";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AmountInput } from "@/components/ui/amount-input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, Copy, Loader2, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { R, connorsStatus, exits, nextSession, positionStatus, shares, type Candidate, type ConnorsOrder, type Kind, type Option, type Row, type Trade } from "@/lib/wdsEngine";
import { ConnorsGuide, KIND_LABEL, StrategyBadge } from "@/components/dipdesk/Connors";
import { Section, TradeTable, WithWaiting, limitRows, type TradeRow } from "@/components/dipdesk/TodayTrades";
import {
  COMMISSION, bothTimes, clockBoth, fetchLive, marketOpen, num, nyClock, nyNow, pct, periodStart, shareCount, summarize, usd, vol, type LiveQuote, type Summary,
} from "@/lib/dipDesk";

// The wds_ tables aren't in the generated types; use an untyped client for them.
const db = supabase as unknown as SupabaseClient;

interface ScanResult {
  session: string;
  preliminary: boolean;
  candidates: Candidate[];
  /** S&P 500 and ETFs first, then other stocks (view only); highest price first in each group. */
  options?: Option[];
  othersScanned?: number;
  confirmed: Candidate[];
  /** Connors RSI limit buys for the next session (lowest Connors RSI first) and those working today. */
  connorsNext?: ConnorsOrder[];
  connorsActive?: ConnorsOrder[];
  freeSlots?: number;
  trades: Trade[];
  open: Trade[];
  eligibleThisWeek: number;
  scanned: number;
  stale: string[];
}
interface Position {
  id: string;
  symbol: string;
  bought: string;
  entry_price: number;
  atr: number;
  shares: number;
  sold: string | null;
  sell_price: number | null;
  strategy?: Strategy;
}
type Strategy = Kind;
interface HistoryRow {
  symbol: string;
  book: string;
  bought: string;
  buy_price: number;
  sold: string | null;
  sell_price: number | null;
  days: number | null;
  net_return: number | null;
  exit_reason: string | null;
  source: string;
  atr?: number | null;
}
type Period = "30d" | "3m" | "12m" | "all";
type Outcome = "all" | "win" | "loss";

const PAGE = 50;

/** Error text from an edge function call (the function sends {error}). */
async function fnError(e: unknown): Promise<string> {
  const ctx = (e as { context?: Response })?.context;
  if (ctx && typeof ctx.json === "function") {
    try {
      const b = await ctx.json();
      if (b?.error) return String(b.error);
    } catch {
      /* not JSON */
    }
  }
  return e instanceof Error ? e.message : String(e);
}

const DipDesk = () => {
  usePageMeta({ title: "Dip Desk", path: "/dip-desk", noindex: true });
  const { user } = useAuth();
  const { toast } = useToast();
  const [access, setAccess] = useState<boolean | null>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!user) return;
    void db
      .from("wds_access")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle()
      .then(({ data }) => setAccess(!!data));
  }, [user]);

  if (access === null) {
    return (
      <Shell>
        <div className="flex justify-center py-24"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      </Shell>
    );
  }
  if (!access) {
    return (
      <Shell>
        <Card className="mx-auto mt-10 max-w-md"><CardContent className="py-10 text-center text-muted-foreground">Not available</CardContent></Card>
      </Shell>
    );
  }
  return (
    <Shell>
      <Desk userId={user!.id} now={now} toast={toast} />
    </Shell>
  );
};

const Shell = ({ children }: { children: React.ReactNode }) => (
  <div className="flex min-h-screen flex-col bg-background">
    <Navigation />
    <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-10 pt-20 md:pt-24">{children}</main>
    <footer className="border-t py-4 text-center text-xs text-muted-foreground">Signals only. This page doesn't place orders.</footer>
  </div>
);

type ToastFn = ReturnType<typeof useToast>["toast"];

const Desk = ({ userId, now, toast }: { userId: string; now: Date; toast: ToastFn }) => {
  const [account, setAccount] = useState<number | null>(null);
  const [accountInput, setAccountInput] = useState("");
  const [scan, setScan] = useState<{ result: ScanResult; scanned_at: string } | null>(null);
  const [positions, setPositions] = useState<Position[]>([]);
  const [states, setStates] = useState<Map<string, Row[]>>(new Map());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<{ done: number; total: number } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [form, setForm] = useState<
    | null
    | { mode: "buy" | "edit"; id?: string; symbol: string; price: string; shares: string; date: string; atr: string; strategy?: Strategy }
  >(null);
  const [sellForm, setSellForm] = useState<null | { id: string; symbol: string; price: string; date: string }>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    const [s, sc, p] = await Promise.all([
      db.from("wds_settings").select("account_size").eq("user_id", userId).maybeSingle(),
      db.from("wds_scan").select("result, scanned_at").eq("id", 1).maybeSingle(),
      db.from("wds_positions").select("*").eq("user_id", userId).order("bought", { ascending: false }),
    ]);
    const err = s.error || sc.error || p.error;
    if (err) setLoadError(err.message);
    if (s.data) {
      setAccount(Number(s.data.account_size));
      setAccountInput(String(s.data.account_size));
    }
    setScan(sc.data ? { result: sc.data.result as ScanResult, scanned_at: sc.data.scanned_at as string } : null);
    const pos = ((p.data ?? []) as Position[]).map((x) => ({
      ...x, entry_price: Number(x.entry_price), atr: Number(x.atr), sell_price: x.sell_price == null ? null : Number(x.sell_price),
    }));
    setPositions(pos);
    // SPY too: its RSI(2) is the Connors RSI market filter
    const syms = [...new Set([...pos.filter((x) => !x.sold).map((x) => x.symbol), "SPY"])];
    const { data, error } = await db.from("wds_state").select("symbol, rows").in("symbol", syms);
    if (error) setLoadError(error.message);
    setStates(new Map((data ?? []).map((r: { symbol: string; rows: Row[] }) => [r.symbol, r.rows])));
  }, [userId]);
  useEffect(() => {
    void load();
  }, [load]);

  const saveAccount = async () => {
    const v = Number(accountInput);
    if (!(v > 0)) return toast({ title: "Enter an account size above $0", variant: "destructive" });
    const { error } = await db.from("wds_settings").upsert({ user_id: userId, account_size: v });
    if (error) return toast({ title: "Couldn't save", description: error.message, variant: "destructive" });
    setAccount(v);
    toast({ title: "Account size saved" });
  };

  const scanNow = async () => {
    setScanError(null);
    setScanning({ done: 0, total: 1 });
    try {
      let offset: number | null = 0;
      while (offset !== null) {
        const { data, error } = await supabase.functions.invoke("wds-scan", { body: { mode: "batch", offset } });
        if (error) throw new Error(await fnError(error));
        if (data?.error) throw new Error(data.error);
        const next: number | null = data.next;
        setScanning({ done: next ?? data.total, total: data.total });
        offset = next;
      }
      const { data, error } = await supabase.functions.invoke("wds-scan", { body: { mode: "finish" } });
      if (error) throw new Error(await fnError(error));
      if (data?.error) throw new Error(data.error);
      toast({ title: "Scan finished", description: `${data.scanned} symbols checked.` });
      await load();
    } catch (e) {
      setScanError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(null);
    }
  };

  // ---------- today's orders ----------
  const t = nyNow(now);
  const open = positions.filter((p) => !p.sold);
  const res = scan?.result;
  const sessionToday = !!res && res.session === t.date && !t.weekend;
  const oldData = !!scan && marketOpen(now) && now.getTime() - Date.parse(scan.scanned_at) > 20 * 60000;

  // ---------- live prices, 3:30 to 4:00 pm New York: only the symbols already in Today's orders ----------
  const [liveOn, setLiveOn] = useState(true);
  const [live, setLive] = useState<{ at: Date; quotes: Map<string, LiveQuote> } | null>(null);
  const [liveFailed, setLiveFailed] = useState(false);
  const liveWindow = sessionToday && !t.weekend && t.hm >= 1530 && t.hm < 1600;
  const liveSyms = useMemo(() => (res?.candidates ?? []).map((c) => c.symbol).join(","), [res]);
  useEffect(() => {
    if (!liveOn || !liveWindow || !liveSyms) return;
    let stopped = false;
    const tick = async () => {
      const tt = nyNow(new Date());
      if (tt.hm < 1530 || tt.hm >= 1600) return;
      const syms = liveSyms.split(",");
      const got = await Promise.allSettled(syms.map((s) => fetchLive(s)));
      if (stopped) return;
      const allOk = got.every((g) => g.status === "fulfilled");
      // a symbol that fails keeps its last good numbers; the time shown is the last fully good update
      setLive((prev) => {
        const quotes = new Map(prev?.quotes ?? []);
        got.forEach((g, i) => g.status === "fulfilled" && quotes.set(syms[i], g.value));
        const at = allOk ? new Date() : prev?.at ?? null;
        return at ? { at, quotes } : prev;
      });
      setLiveFailed(!allOk);
    };
    void tick();
    const id = setInterval(() => void tick(), 15000);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [liveOn, liveWindow, liveSyms]);
  const liveQuotes = liveOn && liveWindow ? live?.quotes ?? null : null;

  const orders = useMemo(() => {
    if (!res) return { rows: [], skipped: [] as { symbol: string; why: string }[] };
    const closed = t.hm >= 1600;
    const held = new Set(open.map((p) => p.symbol));
    const soldToday = new Set(positions.filter((p) => p.sold === t.date).map((p) => p.symbol));
    const invested = open.reduce((s, p) => s + p.entry_price * p.shares, 0);
    let cash = account != null ? account - invested : 0;
    let slots = R.slots - open.length;
    const skipped: { symbol: string; why: string }[] = [];
    const rows = res.candidates.flatMap((c0) => {
      // live: same IBS / limit formulas as the engine, from today's high, low and latest price
      const q = liveQuotes?.get(c0.symbol);
      let c = c0;
      if (q && q.high > q.low) {
        const line = c0.book === "ETF" ? R.ibsEtf : R.ibsStock, ibs = (q.price - q.low) / (q.high - q.low);
        c = { ...c0, price: q.price, ibs, limit: Math.floor((q.low + line * (q.high - q.low)) * 100) / 100, qualifies: ibs < line };
      }
      if (held.has(c.symbol)) return (skipped.push({ symbol: c.symbol, why: "you hold it" }), []);
      if (soldToday.has(c.symbol)) return (skipped.push({ symbol: c.symbol, why: "sold today" }), []);
      const e = exits(c.limit, c.atr, res.session);
      // after 4 pm a row that didn't qualify is not a trade: no order, no sizing
      if (closed && !c.qualifies) return [{ c, qty: null as number | null, room: true, dead: true, ...e }];
      if (account == null) return [{ c, qty: null as number | null, room: true, dead: false, ...e }];
      const qty = slots > 0 && cash > 0 ? shares(account, c.limit, c.atr, cash) : 0;
      if (qty <= 0) return [{ c, qty: 0, room: false, dead: false, ...e }];
      cash -= qty * c.limit;
      slots -= 1;
      return [{ c, qty, room: true, dead: false, ...e }];
    });
    return { rows, skipped };
  }, [res, open, positions, account, t.date, t.hm, liveQuotes]);

  // order window by New York time: limit-on-close until 3:50, nothing 3:50-3:54, plain limit day order 3:55-3:59
  const phase: "early" | "loc" | "wait" | "limit" | "closed" =
    t.hm < 1530 ? "early" : t.hm < 1550 ? "loc" : t.hm < 1555 ? "wait" : t.hm < 1600 ? "limit" : "closed";
  const status = !sessionToday
    ? "The market is closed today (weekend or holiday), or today's session hasn't started. No limit-on-close orders yet."
    : phase === "early"
      ? "Early look. Scan again at 3:30 pm."
      : phase === "loc"
        ? "Place LIMIT-ON-CLOSE orders now (deadline 3:50 pm)"
        : phase === "wait"
          ? "Limit-on-close deadline passed. Wait for 3:55 pm."
          : phase === "limit"
            ? "Buy now with a plain LIMIT day order, only on rows marked Signal now"
            : "Too late for new orders today.";

  // ---------- rows for the Today's trades box ----------
  const freeCash = account != null ? account - open.reduce((x, p) => x + p.entry_price * p.shares, 0) : 0;
  const spyRsi2 = states.get("SPY")?.at(-1)?.rsi2 ?? null;
  const limitPrelim = !!res && (res.preliminary || (res.session === t.date && !t.weekend && t.hm < 1615));
  const wdsRows: TradeRow[] = orders.rows.map(({ c, qty, room, dead, target, stop }) => {
    const lim = `$${c.limit.toFixed(2)}`;
    const ticket = !qty || dead || phase === "wait" || (phase === "limit" && !c.qualifies)
      ? ""
      : phase === "limit"
        ? `BUY ${shareCount(qty)} ${c.symbol}, limit ${lim}, day order`
        : `BUY ${shareCount(qty)} ${c.symbol}, limit-on-close at ${lim}`;
    return {
      key: `WDS-${c.symbol}`,
      kind: "WDS",
      symbol: c.symbol,
      book: c.book,
      tag: { label: c.qualifies ? "Signal now" : dead ? "Didn't qualify" : "Close to a signal", strong: c.qualifies },
      detail: `Now ${usd(c.price)} · IBS ${num(c.ibs)} · RSI(2) ${num(c.rsi2, 1)} · last week ${num(c.wk, 1)} · avg vol ${vol(c.adv)}`,
      buy: c.limit,
      qty: dead ? null : qty,
      noQty: dead ? "—" : !room ? "No room" : undefined,
      target,
      stop,
      sellBy: `Day ${R.maxDays}`,
      ticket,
      note: dead ? "Didn't qualify at the close" : undefined,
      onBought: () => setForm({ mode: "buy", strategy: "WDS", symbol: c.symbol, price: c.limit.toFixed(2), shares: qty ? String(qty) : "", date: t.date, atr: String(Number(c.atr.toFixed(4))) }),
    };
  });
  const buyLimit = (fillDay: "today" | "next") => (o: ConnorsOrder, qty: number | null) =>
    setForm({
      mode: "buy", strategy: o.kind, symbol: o.symbol, price: o.limit.toFixed(2), shares: qty ? String(qty) : "",
      date: fillDay === "today" || (res && res.session < t.date) ? t.date : nextSession(res!.session), atr: String(Number(o.atr.toFixed(4))),
    });
  const activeRows = limitRows(res?.connorsActive ?? [], account, freeCash, buyLimit("today"));
  const nextRows = limitRows(res?.connorsNext ?? [], account, freeCash, buyLimit("next"));

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: "Copied", description: text });
    } catch {
      toast({ title: "Couldn't copy", description: text, variant: "destructive" });
    }
  };

  // ---------- positions ----------
  const savePosition = async () => {
    if (!form) return;
    const price = Number(form.price), qty = Number(form.shares), atr = Number(form.atr);
    if (!(price > 0) || !(qty > 0) || !Number.isInteger(qty) || !(atr > 0) || !form.date || !form.symbol.trim())
      return toast({ title: "Check the fields", description: "Price, shares (whole number), ATR and date are needed.", variant: "destructive" });
    setSaving(true);
    const row = { symbol: form.symbol.trim().toUpperCase(), bought: form.date, entry_price: price, shares: qty, atr, strategy: form.strategy ?? "WDS" };
    const { error } =
      form.mode === "edit" && form.id
        ? await db.from("wds_positions").update(row).eq("id", form.id)
        : await db.from("wds_positions").insert({ ...row, user_id: userId });
    setSaving(false);
    if (error) return toast({ title: "Couldn't save", description: error.message, variant: "destructive" });
    setForm(null);
    void load();
  };
  const saveSale = async () => {
    if (!sellForm) return;
    const price = Number(sellForm.price);
    if (!(price > 0) || !sellForm.date) return toast({ title: "Enter the sell price and date", variant: "destructive" });
    setSaving(true);
    const { error } = await db.from("wds_positions").update({ sold: sellForm.date, sell_price: price }).eq("id", sellForm.id);
    setSaving(false);
    if (error) return toast({ title: "Couldn't save", description: error.message, variant: "destructive" });
    setSellForm(null);
    void load();
  };
  const removePosition = async (p: Position) => {
    if (!window.confirm(`Delete ${p.symbol} bought ${p.bought}?`)) return;
    const { error } = await db.from("wds_positions").delete().eq("id", p.id);
    if (error) return toast({ title: "Couldn't delete", description: error.message, variant: "destructive" });
    void load();
  };

  return (
    <div className="space-y-6 animate-fade-in">
      <div>
        <h1 className="font-['Space_Grotesk'] text-3xl font-bold">Dip Desk</h1>
        <p className="text-sm text-muted-foreground">Weekly Dip Scalp · S&amp;P 500 and 20 ETFs · {clockBoth(now)}</p>
      </div>

      {loadError && <ErrorBox text={loadError} />}

      {/* Top bar */}
      <Card>
        <CardContent className="flex flex-col gap-4 p-4 md:flex-row md:items-end md:justify-between">
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="acct">Account size ($)</Label>
              <AmountInput id="acct" grouping="us" value={accountInput} onValueChange={setAccountInput} allowDecimal={false} className="w-44" placeholder="e.g. 1000000" />
            </div>
            <Button variant="outline" onClick={() => void saveAccount()} disabled={!accountInput || Number(accountInput) === account}>
              Save
            </Button>
          </div>
          <div className="space-y-1 text-sm md:text-right">
            <p className="text-muted-foreground">
              Last scan: {scan ? bothTimes(scan.scanned_at) : "never"}
              {res ? ` · session ${res.session}${res.preliminary ? " (prices still moving)" : ""}` : ""}
            </p>
            <Button onClick={() => void scanNow()} disabled={!!scanning} className="gap-2">
              {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {scanning ? "Scanning…" : "Scan now"}
            </Button>
          </div>
        </CardContent>
        {scanning && (
          <CardContent className="space-y-1 pt-0">
            <Progress value={(scanning.done / scanning.total) * 100} />
            <p className="text-xs text-muted-foreground">
              {scanning.total > 1 ? `${scanning.done} of ${scanning.total} symbols loaded` : "Starting…"}
            </p>
          </CardContent>
        )}
        {scanError && <CardContent className="pt-0"><ErrorBox text={`Scan failed: ${scanError}`} /></CardContent>}
        {oldData && (
          <CardContent className="pt-0">
            <div className="flex items-center gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm font-medium text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4" /> Old data: the last scan is more than 20 minutes old and the market is open. Scan again.
            </div>
          </CardContent>
        )}
      </Card>

      {/* Today's trades: every strategy in one box */}
      <Card>
        <CardHeader className="space-y-3">
          <CardTitle className="font-['Space_Grotesk']">Today's trades</CardTitle>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Account", account == null ? "Not set" : usd(account, 0)],
              ["Your open positions", `${open.length} of ${R.slots}`],
              ["Free slots", `${Math.max(0, R.slots - open.length)}`],
              ["Free cash", account == null ? "—" : usd(Math.max(0, freeCash), 0)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-md border p-2">
                <p className="text-xs text-muted-foreground">{k}</p>
                <p className="font-semibold tabular-nums">{v}</p>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><StrategyBadge kind="WDS" /> buy at today's close, target + stop, sell by day {R.maxDays}</span>
            <span className="flex items-center gap-1.5"><StrategyBadge kind="Connors" /> next-day limit buy, fixed target, no stop, day {R.crDays}</span>
            <span className="flex items-center gap-1.5"><StrategyBadge kind="BigDrop" /> next-day limit buy, fixed target, no stop, day {R.bgDays}</span>
          </div>
          {account == null && <p className="text-sm text-amber-700 dark:text-amber-400">Enter your account size above to see share quantities.</p>}
        </CardHeader>
        <CardContent className="space-y-5">
          <Section
            n={1}
            title="Buy at today's close (WDS)"
            right={
              sessionToday && (
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <label className="flex items-center gap-2">
                    <Switch checked={liveOn} onCheckedChange={setLiveOn} aria-label="Live prices" />
                    Live
                  </label>
                  {liveOn && liveWindow && live && !liveFailed && (
                    <span className="flex items-center gap-2 text-green-700 dark:text-green-400">
                      <span className="relative flex h-2.5 w-2.5">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-500 opacity-75" />
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-green-500" />
                      </span>
                      Live, updated {nyClock(live.at)}
                    </span>
                  )}
                  {liveOn && liveWindow && liveFailed && (
                    <span className="text-amber-700 dark:text-amber-400">Live update failed, last good at {live ? nyClock(live.at) : "—"}</span>
                  )}
                  {liveOn && liveWindow && !live && !liveFailed && <span className="text-muted-foreground">Live: loading…</span>}
                  {(!liveWindow || !liveOn) && <span className="text-xs text-muted-foreground">Prices update by themselves 3:30 to 4:00 pm New York.</span>}
                </div>
              )
            }
            sub={
              res && sessionToday ? (
                <div className="space-y-1">
                  <p className="font-medium">{status}</p>
                  <p className="text-sm text-muted-foreground">
                    Use <strong className="text-foreground">limit-on-close</strong> orders at the buy price shown, never market-on-close. The limit only fills if the
                    close is low enough in the day's range, so "Close to a signal" rows buy only if they turn into real signals by the close.
                  </p>
                  {!res.candidates.some((c) => c.qualifies) && orders.rows.length > 0 && <p className="text-sm font-medium">No signal yet. These are close to one.</p>}
                </div>
              ) : null
            }
            empty={
              !res ? "No scan yet. Press Scan now."
                : !sessionToday ? "No close buys: the market is closed today (weekend or holiday), or today's session hasn't started."
                : orders.rows.length === 0 ? "No trades today."
                : null
            }
          >
            <TradeTable rows={wdsRows} onCopy={(x) => void copy(x)} />
          </Section>
          {res && sessionToday && (orders.skipped.length > 0 || (t.hm >= 1600 && !res.preliminary)) && (
            <div className="space-y-3">
              {orders.skipped.length > 0 && (
                <p className="text-xs text-muted-foreground">Skipped: {orders.skipped.map((x) => `${x.symbol} (${x.why})`).join(", ")}</p>
              )}
              {t.hm >= 1600 && !res.preliminary && (
                <div className="space-y-2 rounded-md border p-3">
                  <p className="text-sm font-medium">Signals at the final close, for the record. Don't buy these the next morning.</p>
                  {res.confirmed.length === 0 ? (
                    <p className="text-sm text-muted-foreground">None.</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {res.confirmed.map((c) => (
                        <div key={c.symbol} className="flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-sm">
                          <StrategyBadge kind="WDS" />
                          <span>
                            {c.symbol} (close {usd(c.price)}, IBS {num(c.ibs)}, RSI(2) {num(c.rsi2, 1)})
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7"
                            onClick={() =>
                              setForm({ mode: "buy", strategy: "WDS", symbol: c.symbol, price: c.price.toFixed(2), shares: "", date: res.session, atr: String(Number(c.atr.toFixed(4))) })
                            }
                          >
                            I bought this
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">Only for buys filled at the close. Enter your real fill price and shares.</p>
                </div>
              )}
            </div>
          )}

          <Section
            n={2}
            title="DAY limit orders working today (Connors RSI, Big Drop)"
            sub={<p className="text-sm text-muted-foreground">Placed this morning from the previous close. If one fills, press I bought this and put in the sell target as a good-till-cancelled limit.</p>}
            empty={activeRows.length === 0 ? "No Connors RSI or Big Drop orders working today." : null}
          >
            <TradeTable rows={activeRows} onCopy={(x) => void copy(x)} />
          </Section>

          <Section
            n={3}
            title="DAY limit orders for the next session (Connors RSI, Big Drop)"
            right={limitPrelim ? <Badge variant="outline">Preliminary: final after 4:15 pm</Badge> : undefined}
            sub={
              <p className="text-sm text-muted-foreground">
                {res?.freeSlots != null && <strong className="text-foreground">{res.freeSlots} of {R.slots} slots free. </strong>}
                Place these after 4:15 pm or before the next open, as DAY limit orders. Most won't fill. When one fills, press{" "}
                <strong className="text-foreground">I bought this</strong>, then put in a good-till-cancelled sell limit at the target My positions shows
                (Connors: fill + 0.3 x ATR, sell at the close of day 5; Big Drop: fill + 0.2 x ATR, sell at the close of day 10). There is no stop.
              </p>
            }
            empty={
              nextRows.length > 0 ? null
                : `No Connors RSI or Big Drop signal today.${spyRsi2 != null && spyRsi2 >= R.crSpyMax ? ` (Connors needs the market oversold: SPY RSI(2) is ${num(spyRsi2, 1)}.)` : ""}`
            }
          >
            <WithWaiting rows={nextRows} onCopy={(x) => void copy(x)} />
          </Section>
          {res && res.stale.length > 0 && <p className="text-xs text-muted-foreground">Not on today's session: {res.stale.join(", ")}</p>}
        </CardContent>
      </Card>

      <ConnorsGuide />

      <AllStocks res={res} onRefreshed={load} toast={toast} account={account} freeCash={freeCash} />

      {/* My positions */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="font-['Space_Grotesk']">My positions</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setForm({ mode: "buy", symbol: "", price: "", shares: "", date: t.date, atr: "" })}>
              Add a position
            </Button>
          </div>
          <CardDescription>
            Place the target as a good-till-cancelled limit sell for regular hours only, not pre-market. WDS targets rise a little every morning (interest);
            Connors RSI and Big Drop targets are fixed, with no stop, and sell at the close on day {R.crDays} (Connors) or day {R.bgDays} (Big Drop).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {open.length === 0 ? (
            <p className="text-sm text-muted-foreground">No open positions.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table className="min-w-[1000px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Bought</TableHead>
                    <TableHead className="text-right">Entry</TableHead>
                    <TableHead className="text-right">Shares</TableHead>
                    <TableHead className="text-right">Days held</TableHead>
                    <TableHead className="text-right">Last close</TableHead>
                    <TableHead className="text-right">Profit / loss</TableHead>
                    <TableHead className="text-right">Target sell price</TableHead>
                    <TableHead className="text-right">Stop price</TableHead>
                    <TableHead className="text-right">Interest so far</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {open.map((p) => {
                    const rows = states.get(p.symbol);
                    const kind: Kind = p.strategy ?? "WDS";
                    const isC = kind !== "WDS";
                    const maxDays = kind === "BigDrop" ? R.bgDays : R.crDays;
                    const st = rows ? (isC ? connorsStatus(rows, p.bought, p.entry_price, p.atr, kind) : positionStatus(rows, p.bought, p.entry_price, p.atr)) : null;
                    const e = st ?? (isC ? { target: p.entry_price + (kind === "BigDrop" ? R.bgTp : R.crTp) * p.atr, stop: null } : exits(p.entry_price, p.atr, p.bought));
                    const pl = st ? (st.price - p.entry_price) * p.shares : null;
                    const alert = st && st.action !== "Hold";
                    return (
                      <TableRow key={p.id} className={alert ? "bg-amber-500/10" : undefined}>
                        <TableCell>
                          <span className="font-semibold">{p.symbol}</span>{" "}
                          <StrategyBadge kind={kind} className="ml-1" />
                        </TableCell>
                        <TableCell>{p.bought}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.entry_price)}</TableCell>
                        <TableCell className="text-right tabular-nums">{shareCount(p.shares)}</TableCell>
                        <TableCell className="text-right tabular-nums">{st ? (isC ? `${st.days} of ${maxDays}` : st.days) : "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{st ? usd(st.price) : "—"}</TableCell>
                        <TableCell className={`text-right tabular-nums ${pl == null ? "" : pl >= 0 ? "text-green-600" : "text-red-600"}`}>
                          {pl == null ? "—" : `${usd(pl)} (${pct(st!.price / p.entry_price - 1)})`}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{usd(e.target)}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.stop == null ? "No stop" : usd(e.stop)}</TableCell>
                        <TableCell className="text-right tabular-nums">{st ? usd(st.interest * p.shares) : "—"}</TableCell>
                        <TableCell className={alert ? "font-semibold text-amber-700 dark:text-amber-400" : ""}>
                          {st ? st.action : "No price data yet. Scan to update."}
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Button size="sm" variant="outline" onClick={() => setSellForm({ id: p.id, symbol: p.symbol, price: st ? st.price.toFixed(2) : "", date: t.date })}>
                              Sold
                            </Button>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="h-8 w-8"
                              aria-label={`Edit ${p.symbol}`}
                              onClick={() => setForm({ mode: "edit", id: p.id, symbol: p.symbol, price: String(p.entry_price), shares: String(p.shares), date: p.bought, atr: String(p.atr), strategy: p.strategy ?? "WDS" })}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Delete ${p.symbol}`} onClick={() => void removePosition(p)}>
                              <Trash2 className="h-4 w-4 text-destructive" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <PastTrades open={res?.open ?? []} positions={positions} onEdit={(p) => setForm({ mode: "edit", id: p.id, symbol: p.symbol, price: String(p.entry_price), shares: String(p.shares), date: p.bought, atr: String(p.atr), strategy: p.strategy ?? "WDS" })} onDelete={(p) => void removePosition(p)} />

      {/* Buy / edit form */}
      <Dialog open={!!form} onOpenChange={(o) => !o && setForm(null)}>
        <DialogContent className="sm:max-w-md">
          {form && (
            <>
              <DialogHeader>
                <DialogTitle>{form.mode === "edit" ? `Edit ${form.symbol}` : form.symbol ? `I bought ${form.symbol}` : "Add a position"}</DialogTitle>
                <DialogDescription>Enter what you actually got filled at.</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Symbol">
                  <Input value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })} />
                </Field>
                <Field label="Date bought (New York)">
                  <Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
                </Field>
                <Field label="Fill price ($)">
                  <Input inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
                </Field>
                <Field label="Shares">
                  <Input inputMode="numeric" value={form.shares} onChange={(e) => setForm({ ...form, shares: e.target.value.replace(/\D/g, "") })} />
                </Field>
                <Field label="ATR (from the scan)">
                  <Input inputMode="decimal" value={form.atr} onChange={(e) => setForm({ ...form, atr: e.target.value })} />
                </Field>
                <Field label="Strategy">
                  <Select value={form.strategy ?? "WDS"} onValueChange={(v) => setForm({ ...form, strategy: v as Strategy })}>
                    <SelectTrigger aria-label="Strategy"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="WDS">WDS</SelectItem>
                      <SelectItem value="Connors">Connors RSI</SelectItem>
                      <SelectItem value="BigDrop">Big Drop</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
                {Number(form.price) > 0 && Number(form.atr) > 0 && (
                  <div className="col-span-2 text-xs text-muted-foreground">
                    {form.strategy === "Connors" || form.strategy === "BigDrop" ? (
                      <>
                        Target {usd(Number(form.price) + (form.strategy === "BigDrop" ? R.bgTp : R.crTp) * Number(form.atr))} (fixed) · No stop · sell at the
                        close on day {form.strategy === "BigDrop" ? R.bgDays : R.crDays}
                      </>
                    ) : (
                      <>
                        Target {usd(exits(Number(form.price), Number(form.atr), form.date || undefined).target)} · Stop{" "}
                        {usd(exits(Number(form.price), Number(form.atr), form.date || undefined).stop)}
                      </>
                    )}
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setForm(null)}>Cancel</Button>
                <Button onClick={() => void savePosition()} disabled={saving}>{saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Sold form */}
      <Dialog open={!!sellForm} onOpenChange={(o) => !o && setSellForm(null)}>
        <DialogContent className="sm:max-w-sm">
          {sellForm && (
            <>
              <DialogHeader>
                <DialogTitle>Sold {sellForm.symbol}</DialogTitle>
                <DialogDescription>Enter the price you sold at.</DialogDescription>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Sell price ($)">
                  <Input inputMode="decimal" value={sellForm.price} onChange={(e) => setSellForm({ ...sellForm, price: e.target.value })} />
                </Field>
                <Field label="Date sold (New York)">
                  <Input type="date" value={sellForm.date} onChange={(e) => setSellForm({ ...sellForm, date: e.target.value })} />
                </Field>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSellForm(null)}>Cancel</Button>
                <Button onClick={() => void saveSale()} disabled={saving}>Save</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="space-y-1">
    <Label>{label}</Label>
    {children}
  </div>
);

const ErrorBox = ({ text }: { text: string }) => (
  <div className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {text}
  </div>
);

const SummaryBar = ({ s, extra }: { s: Summary | null; extra?: React.ReactNode }) => {
  if (!s) return <div className="skeleton-shimmer h-16 rounded-md" />;
  const items: [string, string][] = [
    ["Trades", String(s.trades)],
    ["Win rate", s.winRate == null ? "—" : `${(s.winRate * 100).toFixed(1)}%`],
    ["Avg per trade", pct(s.avg)],
    ["Avg win", pct(s.avgWin)],
    ["Avg loss", pct(s.avgLoss)],
    ["Worst trade", pct(s.worst)],
    ["Longest losing streak", String(s.losingStreak)],
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-md border p-2">
          <p className="text-xs text-muted-foreground">{k}</p>
          <p className="font-semibold tabular-nums">{v}</p>
        </div>
      ))}
      {extra}
    </div>
  );
};

type StockFilter = "all" | "sp500" | "signal";

/** Everything the scan found worth seeing. Other stocks are view only: never traded. */
const AllStocks = ({ res, onRefreshed, toast, account, freeCash }: {
  res: ScanResult | undefined; onRefreshed: () => Promise<void>; toast: ToastFn; account: number | null; freeCash: number;
}) => {
  const [filter, setFilter] = useState<StockFilter>("all");
  const [refreshing, setRefreshing] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = res?.options ?? [];
  // Keep the scan's order: S&P 500 and ETFs always first. Filters only hide rows.
  const shown = options.filter((o) => (filter === "sp500" ? o.group === "sp500" : filter === "signal" ? o.qualifies : true));
  const sp = shown.filter((o) => o.group === "sp500"), other = shown.filter((o) => o.group === "other");
  const counts = {
    all: options.length,
    sp500: options.filter((o) => o.group === "sp500").length,
    signal: options.filter((o) => o.qualifies).length,
  };

  const refreshList = async () => {
    setError(null);
    setRefreshing({ done: 0, total: 1 });
    try {
      let offset: number | null = 0;
      while (offset !== null) {
        const { data, error: e } = await supabase.functions.invoke("wds-scan", { body: { mode: "weekly", offset } });
        if (e) throw new Error(await fnError(e));
        if (data?.error) throw new Error(data.error);
        const next: number | null = data.next;
        setRefreshing({ done: next ?? data.total, total: data.total });
        offset = next;
      }
      toast({ title: "Full list refreshed", description: "Press Scan now to see the other stocks in today's list." });
      await onRefreshed();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRefreshing(null);
    }
  };

  const table = (rows: Option[]) => (
    <div className="overflow-x-auto">
      <Table className="min-w-[1150px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
        <TableHeader>
          <TableRow>
            <TableHead>Symbol</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">Buy price</TableHead>
            <TableHead className="text-right">Shares</TableHead>
            <TableHead className="text-right">Cost</TableHead>
            <TableHead className="text-right">Target</TableHead>
            <TableHead className="text-right">Stop loss</TableHead>
            <TableHead className="text-right">IBS</TableHead>
            <TableHead className="text-right">RSI(2)</TableHead>
            <TableHead className="text-right">Last week RSI(2)</TableHead>
            <TableHead className="text-right">Avg volume</TableHead>
            <TableHead>Signal</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((o) => {
            // same buy price the target and stop are worked out from; shares sized like Today's trades
            const buy = Math.min(o.price, o.limit);
            const qty = account == null ? null : freeCash > 0 ? shares(account, buy, o.atr, freeCash) : 0;
            return (
            <TableRow key={o.symbol}>
              <TableCell className="font-semibold">
                {o.symbol} <span className="text-xs font-normal text-muted-foreground">{o.book}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{usd(o.price)}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{usd(buy)}</TableCell>
              <TableCell className="text-right font-bold tabular-nums">{qty == null ? "—" : qty === 0 ? <span className="text-xs font-normal text-muted-foreground">No cash left</span> : shareCount(qty)}</TableCell>
              <TableCell className="text-right tabular-nums">{qty ? usd(qty * buy) : "—"}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums text-green-600">{usd(o.target)}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums text-red-600">{usd(o.stop)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.ibs)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.rsi2, 1)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.wk, 1)}</TableCell>
              <TableCell className="text-right tabular-nums">{vol(o.adv)}</TableCell>
              <TableCell>
                <Badge variant={o.qualifies ? "default" : "outline"}>{o.qualifies ? "Signal now" : "Close to a signal"}</Badge>
              </TableCell>
              <TableCell className="text-sm">
                {o.group === "other" ? (
                  <span className="text-muted-foreground">View only: not traded</span>
                ) : o.tradable ? (
                  <span className="font-medium text-primary">In Today's trades</span>
                ) : (
                  <span className="text-muted-foreground">Not in today's top picks</span>
                )}
              </TableCell>
            </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="font-['Space_Grotesk']">All stocks</CardTitle>
          <Button size="sm" variant="outline" className="gap-2" onClick={() => void refreshList()} disabled={!!refreshing}>
            {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            {refreshing ? "Refreshing…" : "Refresh full list"}
          </Button>
        </div>
        <CardDescription>
          You trade only the S&amp;P 500 and the 20 ETFs. Other stocks are shown for information only. Shares are sized from your account and
          free cash, as if this were your only buy today; target and stop loss are for a buy at the buy price.
          {res ? ` Checked ${res.scanned} S&P 500 and ETF symbols and ${res.othersScanned ?? 0} other stocks.` : ""}
        </CardDescription>
        {refreshing && (
          <div className="space-y-1">
            <Progress value={(refreshing.done / refreshing.total) * 100} />
            <p className="text-xs text-muted-foreground">
              {refreshing.total > 1 ? `${refreshing.done} of ${refreshing.total} stocks checked` : "Starting…"}
            </p>
          </div>
        )}
        {error && <ErrorBox text={`Refresh failed: ${error}`} />}
        <div className="inline-flex w-fit flex-wrap rounded-md border p-0.5">
          {([
            ["all", `All (${counts.all})`],
            ["sp500", `S&P 500 only (${counts.sp500})`],
            ["signal", `Signal now only (${counts.signal})`],
          ] as [StockFilter, string][]).map(([v, label]) => (
            <Button key={v} size="sm" variant={filter === v ? "secondary" : "ghost"} className="h-7" onClick={() => setFilter(v)}>
              {label}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {!res ? (
          <p className="text-sm text-muted-foreground">No scan yet.</p>
        ) : (
          <>
            <div className="space-y-2">
              <h3 className="font-semibold">S&amp;P 500 and ETFs ({sp.length})</h3>
              {sp.length ? table(sp) : <p className="text-sm text-muted-foreground">None right now.</p>}
            </div>
            {filter !== "sp500" && (
              <div className="space-y-2">
                <h3 className="font-semibold">Other stocks: view only ({other.length})</h3>
                <p className="text-sm text-muted-foreground">
                  Not part of the tested strategy. If you buy one, use this target and stop, move the sell limit up every morning (interest), and sell
                  at the close on day 20.
                </p>
                {other.length ? table(other) : <p className="text-sm text-muted-foreground">None right now.</p>}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
};

const PastTrades = ({
  open, positions, onEdit, onDelete,
}: { open: Trade[]; positions: Position[]; onEdit: (p: Position) => void; onDelete: (p: Position) => void }) => {
  const [period, setPeriod] = useState<Period>("30d");
  const [symbol, setSymbol] = useState("");
  const [outcome, setOutcome] = useState<Outcome>("all");
  const [strat, setStrat] = useState<"all" | Strategy>("all");
  const [byStrat, setByStrat] = useState<Record<Strategy, Summary> | null>(null);
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [count, setCount] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sym = symbol.trim().toUpperCase();
  const from = periodStart(period);

  // Same filters for the list and the summary.
  const filtered = useCallback(
    (cols: string, withCount = false) => {
      let x = db.from("wds_history").select(cols, withCount ? { count: "exact" } : undefined);
      if (from) x = x.gte("bought", from);
      if (sym) x = x.eq("symbol", sym);
      if (outcome === "win") x = x.gt("net_return", 0);
      if (outcome === "loss") x = x.lte("net_return", 0);
      if (strat === "Connors" || strat === "BigDrop") x = x.eq("book", strat);
      if (strat === "WDS") x = x.in("book", ["ETF", "stock"]);
      return x;
    },
    [from, sym, outcome, strat],
  );

  const loadPage = useCallback(
    async (offset: number) => {
      setBusy(true);
      setError(null);
      const { data, error: e, count: n } = await filtered("*", true)
        .order("bought", { ascending: false })
        .order("symbol")
        .range(offset, offset + PAGE - 1);
      setBusy(false);
      if (e) return setError(e.message);
      const got = (data ?? []) as unknown as HistoryRow[];
      setRows((r) => (offset === 0 ? got : [...r, ...got]));
      setCount(n ?? 0);
    },
    [filtered],
  );

  useEffect(() => {
    void loadPage(0);
    setSummary(null);
    setByStrat(null);
    let alive = true;
    void (async () => {
      const all: number[] = [];
      const per: Record<Strategy, number[]> = { WDS: [], Connors: [], BigDrop: [] };
      for (let a = 0; ; a += 1000) {
        const { data, error: e } = await filtered("net_return, bought, symbol, book")
          .order("bought")
          .order("symbol")
          .range(a, a + 999);
        if (e) {
          if (alive) setError(e.message);
          return;
        }
        for (const r of (data ?? []) as unknown as { net_return: number | null; book: string }[]) {
          const v = Number(r.net_return ?? 0);
          all.push(v);
          per[r.book === "Connors" || r.book === "BigDrop" ? r.book : "WDS"].push(v);
        }
        if (!data || data.length < 1000) break;
      }
      if (alive) {
        setSummary(summarize(all));
        setByStrat({ WDS: summarize(per.WDS), Connors: summarize(per.Connors), BigDrop: summarize(per.BigDrop) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadPage, filtered]);

  const openRows = open.filter(
    (o) =>
      (!from || o.bought >= from) &&
      (!sym || o.symbol === sym) &&
      (outcome === "all" || (outcome === "win" ? o.ret > 0 : o.ret <= 0)) &&
      (strat === "all" || (o.kind ?? "WDS") === strat),
  );

  // My own closed positions, after commission.
  const mine = positions
    .filter((p) => p.sold && p.sell_price != null)
    .filter((p) => (!from || p.bought >= from) && (!sym || p.symbol === sym) && (strat === "all" || (p.strategy ?? "WDS") === strat))
    .map((p) => {
      const cost = p.entry_price * p.shares;
      const profit = (p.sell_price! - p.entry_price) * p.shares - 2 * COMMISSION * p.shares;
      return { p, profit, ret: profit / cost, days: Math.round((Date.parse(p.sold!) - Date.parse(p.bought)) / 86400000) };
    })
    .filter((x) => outcome === "all" || (outcome === "win" ? x.ret > 0 : x.ret <= 0));
  const mineSorted = [...mine].sort((a, b) => a.p.bought.localeCompare(b.p.bought));
  const mineSummary = summarize(mineSorted.map((x) => x.ret));
  const mineProfit = mine.reduce((s, x) => s + x.profit, 0);

  return (
    <Card>
      <CardHeader className="space-y-3">
        <CardTitle className="font-['Space_Grotesk']">Past trades</CardTitle>
        <div className="flex flex-wrap gap-2">
          <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="3m">Last 3 months</SelectItem>
              <SelectItem value="12m">Last 12 months</SelectItem>
              <SelectItem value="all">All</SelectItem>
            </SelectContent>
          </Select>
          <Input value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="Symbol" className="w-28 uppercase" aria-label="Symbol" />
          <Select value={outcome} onValueChange={(v) => setOutcome(v as Outcome)}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Winners and losers</SelectItem>
              <SelectItem value="win">Winners</SelectItem>
              <SelectItem value="loss">Losers</SelectItem>
            </SelectContent>
          </Select>
          <Select value={strat} onValueChange={(v) => setStrat(v as "all" | Strategy)}>
            <SelectTrigger className="w-36" aria-label="Strategy"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              <SelectItem value="WDS">WDS</SelectItem>
              <SelectItem value="Connors">Connors</SelectItem>
              <SelectItem value="BigDrop">Big Drop</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="model">
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="model">Model results</TabsTrigger>
            <TabsTrigger value="mine">My trades</TabsTrigger>
            <TabsTrigger value="signals">Past signals</TabsTrigger>
          </TabsList>
          <TabsContent value="model" className="space-y-3">
            <p className="text-sm text-muted-foreground">Model results. Buys at the final closing price, so real results will be lower.</p>
            {error && <ErrorBox text={error} />}
            <SummaryBar s={summary} />
            {byStrat && (
              <p className="text-sm">
                Win rate by strategy:{" "}
                {(["WDS", "Connors", "BigDrop"] as Strategy[]).map((k, i) => (
                  <span key={k}>
                    {i > 0 && " · "}
                    <strong>{KIND_LABEL[k]}</strong> {byStrat[k].winRate == null ? "—" : `${(byStrat[k].winRate! * 100).toFixed(1)}%`}{" "}
                    <span className="text-muted-foreground">({byStrat[k].trades} trades)</span>
                  </span>
                ))}
              </p>
            )}
            <div className="overflow-x-auto">
              <Table className="min-w-[960px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Strategy</TableHead>
                    <TableHead>Bought</TableHead>
                    <TableHead className="text-right">Buy price</TableHead>
                    <TableHead className="text-right">Stop</TableHead>
                    <TableHead>Sold</TableHead>
                    <TableHead className="text-right">Sell price</TableHead>
                    <TableHead className="text-right">Days</TableHead>
                    <TableHead className="text-right">Net return</TableHead>
                    <TableHead>Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {openRows.map((o) => (
                    <TableRow key={`open-${o.symbol}`} className="bg-primary/5">
                      <TableCell className="font-semibold">{o.symbol}</TableCell>
                      <TableCell>{KIND_LABEL[o.kind ?? "WDS"]}</TableCell>
                      <TableCell>{o.bought}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(o.buy)}</TableCell>
                      <TableCell className="text-right tabular-nums">{(o.kind ?? "WDS") !== "WDS" || !o.stop ? "None" : usd(o.stop)}</TableCell>
                      <TableCell>—</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(o.sell)} now</TableCell>
                      <TableCell className="text-right tabular-nums">{o.days}</TableCell>
                      <TableCell className={`text-right tabular-nums ${o.ret >= 0 ? "text-green-600" : "text-red-600"}`}>{pct(o.ret)}</TableCell>
                      <TableCell><Badge variant="outline">Open</Badge></TableCell>
                    </TableRow>
                  ))}
                  {rows.map((r) => {
                    const ret = r.net_return == null ? null : Number(r.net_return);
                    const isC = r.book === "Connors" || r.book === "BigDrop";
                    return (
                      <TableRow key={`${r.symbol}-${r.bought}`}>
                        <TableCell className="font-semibold">{r.symbol}</TableCell>
                        <TableCell>{isC ? KIND_LABEL[r.book as Kind] : "WDS"}</TableCell>
                        <TableCell>{r.bought}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(Number(r.buy_price))}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {isC ? "None" : r.atr == null ? "—" : usd(Number(r.buy_price) - R.sl * Number(r.atr))}
                        </TableCell>
                        <TableCell>{r.sold ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.sell_price == null ? "—" : usd(Number(r.sell_price))}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.days ?? "—"}</TableCell>
                        <TableCell className={`text-right tabular-nums ${ret == null ? "" : ret > 0 ? "text-green-600" : "text-red-600"}`}>{pct(ret)}</TableCell>
                        <TableCell className="text-sm">{r.exit_reason ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                  {!busy && rows.length === 0 && openRows.length === 0 && (
                    <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground">No trades for this filter.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <div className="flex items-center justify-between text-sm text-muted-foreground">
              <span>Showing {rows.length} of {count} closed trades{openRows.length ? ` + ${openRows.length} open (not in the summary)` : ""}</span>
              {rows.length < count && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => void loadPage(rows.length)}>
                  {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Load 50 more
                </Button>
              )}
            </div>
          </TabsContent>
          <TabsContent value="mine" className="space-y-3">
            <p className="text-sm text-muted-foreground">Your own closed positions, after ${COMMISSION} per share each side.</p>
            <SummaryBar
              s={mineSummary}
              extra={
                <div className="rounded-md border p-2">
                  <p className="text-xs text-muted-foreground">Profit after costs</p>
                  <p className={`font-semibold tabular-nums ${mineProfit >= 0 ? "text-green-600" : "text-red-600"}`}>{usd(mineProfit)}</p>
                </div>
              }
            />
            <div className="overflow-x-auto">
              <Table className="min-w-[900px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Bought</TableHead>
                    <TableHead className="text-right">Buy price</TableHead>
                    <TableHead>Sold</TableHead>
                    <TableHead className="text-right">Sell price</TableHead>
                    <TableHead className="text-right">Days</TableHead>
                    <TableHead className="text-right">Shares</TableHead>
                    <TableHead className="text-right">Net return</TableHead>
                    <TableHead className="text-right">Profit</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mine.length === 0 ? (
                    <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground">No closed positions for this filter.</TableCell></TableRow>
                  ) : (
                    [...mine].sort((a, b) => b.p.sold!.localeCompare(a.p.sold!)).map(({ p, profit, ret, days }) => (
                      <TableRow key={p.id}>
                        <TableCell>
                          <span className="font-semibold">{p.symbol}</span>{" "}
                          <StrategyBadge kind={p.strategy ?? "WDS"} className="ml-1" />
                        </TableCell>
                        <TableCell>{p.bought}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.entry_price)}</TableCell>
                        <TableCell>{p.sold}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.sell_price)}</TableCell>
                        <TableCell className="text-right tabular-nums">{days}</TableCell>
                        <TableCell className="text-right tabular-nums">{shareCount(p.shares)}</TableCell>
                        <TableCell className={`text-right tabular-nums ${ret > 0 ? "text-green-600" : "text-red-600"}`}>{pct(ret)}</TableCell>
                        <TableCell className={`text-right tabular-nums ${profit > 0 ? "text-green-600" : "text-red-600"}`}>{usd(profit)}</TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${p.symbol}`} onClick={() => onEdit(p)}><Pencil className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Delete ${p.symbol}`} onClick={() => onDelete(p)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </TabsContent>
          <TabsContent value="signals" className="space-y-3">
            <SignalHistory from={from} sym={sym} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
};

interface SignalRow {
  session: string;
  symbol: string;
  book: string;
  price: number;
  ibs: number | null;
  rsi2: number | null;
  wk: number | null;
  atr: number | null;
  model_bought: boolean;
}

/** Every signal that qualified at a final close, kept forever (saved by the database when a final scan is stored). */
const SignalHistory = ({ from, sym }: { from: string | null; sym: string }) => {
  const [rows, setRows] = useState<SignalRow[]>([]);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const loadPage = useCallback(
    async (offset: number) => {
      setBusy(true);
      setError(null);
      let x = db.from("wds_signals").select("*", { count: "exact" });
      if (from) x = x.gte("session", from);
      if (sym) x = x.eq("symbol", sym);
      const { data, error: e, count: n } = await x.order("session", { ascending: false }).order("symbol").range(offset, offset + PAGE - 1);
      setBusy(false);
      if (e) return setError(e.message);
      const got = ((data ?? []) as SignalRow[]).map((r) => ({
        ...r, price: Number(r.price), ibs: r.ibs == null ? null : Number(r.ibs), rsi2: r.rsi2 == null ? null : Number(r.rsi2),
        wk: r.wk == null ? null : Number(r.wk), atr: r.atr == null ? null : Number(r.atr),
      }));
      setRows((r) => (offset === 0 ? got : [...r, ...got]));
      setCount(n ?? 0);
    },
    [from, sym],
  );
  useEffect(() => {
    void loadPage(0);
  }, [loadPage]);
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Every stock that qualified at a final close, saved from 11 Dec 2026 onward. The period and symbol filters above apply.
      </p>
      {error && <ErrorBox text={error} />}
      <div className="overflow-x-auto">
        <Table className="min-w-[800px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
          <TableHeader>
            <TableRow>
              <TableHead>Signal day</TableHead>
              <TableHead>Symbol</TableHead>
              <TableHead className="text-right">Close (signal price)</TableHead>
              <TableHead className="text-right">IBS</TableHead>
              <TableHead className="text-right">RSI(2)</TableHead>
              <TableHead className="text-right">Last week RSI(2)</TableHead>
              <TableHead className="text-right">ATR</TableHead>
              <TableHead>Model</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-6 text-center text-muted-foreground">{busy ? "Loading…" : "No signals saved yet for these filters."}</TableCell>
              </TableRow>
            ) : (
              rows.map((r) => (
                <TableRow key={`${r.session}-${r.symbol}`}>
                  <TableCell>{r.session}</TableCell>
                  <TableCell>
                    <span className="font-semibold">{r.symbol}</span> <span className="text-xs text-muted-foreground">{r.book}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{usd(r.price)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.ibs == null ? "—" : num(r.ibs)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.rsi2 == null ? "—" : num(r.rsi2, 1)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.wk == null ? "—" : num(r.wk, 1)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.atr == null ? "—" : num(r.atr)}</TableCell>
                  <TableCell>{r.model_bought ? <Badge>Bought</Badge> : <Badge variant="outline">Skipped (no slot)</Badge>}</TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>Showing {rows.length} of {count}</span>
        {rows.length < count && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadPage(rows.length)}>Show more</Button>
        )}
      </div>
    </>
  );
};

export default DipDesk;
