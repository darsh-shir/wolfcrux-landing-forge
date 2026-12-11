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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { AlertTriangle, Copy, Loader2, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { R, exits, positionStatus, shares, type Candidate, type Option, type Row, type Trade } from "@/lib/wdsEngine";
import {
  COMMISSION, bothTimes, clockBoth, marketOpen, num, nyNow, pct, periodStart, shareCount, summarize, usd, type Summary,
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
}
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
    const t = setInterval(() => setNow(new Date()), 30000);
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
  const [spyDays, setSpyDays] = useState<string[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scanning, setScanning] = useState<{ done: number; total: number } | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [form, setForm] = useState<
    | null
    | { mode: "buy" | "edit"; id?: string; symbol: string; price: string; shares: string; date: string; atr: string }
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
    // SPY gives the session dates, so the page knows which session came before the scan's.
    const syms = [...new Set([...pos.filter((x) => !x.sold).map((x) => x.symbol), "SPY"])];
    const { data, error } = await db.from("wds_state").select("symbol, rows").in("symbol", syms);
    if (error) setLoadError(error.message);
    const m = new Map((data ?? []).map((r: { symbol: string; rows: Row[] }) => [r.symbol, r.rows]));
    setSpyDays((m.get("SPY") ?? []).map((r) => r.d));
    setStates(m);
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

  // Signals that qualified at the last final close (the model's buys that day). They stay buyable
  // pre-market and during the next session, at or below the signal price, until that session closes.
  const lastSignals = useMemo(() => {
    if (!res) return null;
    let day: string | null = null;
    if (!res.preliminary) {
      if (t.date === res.session ? t.hm >= 1600 : t.weekend || t.hm < 1600) day = res.session;
    } else if (res.session === t.date && t.hm < 1600) {
      const i = spyDays.indexOf(res.session);
      day = i > 0 ? spyDays[i - 1] : null;
    }
    if (!day) return null;
    const list = res.open.filter((x) => x.bought === day);
    const conf = new Map((res.preliminary ? [] : res.confirmed).map((c) => [c.symbol, c]));
    return { day, list: list.map((x) => ({ symbol: x.symbol, book: x.book, limit: x.buy, atr: x.atr, ibs: conf.get(x.symbol)?.ibs ?? null, rsi2: conf.get(x.symbol)?.rsi2 ?? null, now: x.sell })) };
  }, [res, spyDays, t.date, t.hm, t.weekend]);

  const orders = useMemo(() => {
    const empty = { rows: [], skipped: [] as { symbol: string; why: string }[], last: [] };
    if (!res) return empty;
    const held = new Set(open.map((p) => p.symbol));
    const soldToday = new Set(positions.filter((p) => p.sold === t.date).map((p) => p.symbol));
    const invested = open.reduce((s, p) => s + p.entry_price * p.shares, 0);
    let cash = account != null ? account - invested : 0;
    let slots = R.slots - open.length;
    const skipped: { symbol: string; why: string }[] = [];
    // last session's signals come first: they qualified before today's
    const last = (lastSignals?.list ?? []).flatMap((x) => {
      if (held.has(x.symbol) || soldToday.has(x.symbol)) return [];
      const e = exits(x.limit, x.atr);
      if (account == null) return [{ x, qty: null as number | null, room: true, ...e }];
      const qty = slots > 0 && cash > 0 ? shares(account, x.limit, x.atr, cash) : 0;
      if (qty <= 0) return [{ x, qty: 0, room: false, ...e }];
      cash -= qty * x.limit;
      slots -= 1;
      return [{ x, qty, room: true, ...e }];
    });
    const rows = res.candidates.flatMap((c) => {
      if (held.has(c.symbol)) return (skipped.push({ symbol: c.symbol, why: "you hold it" }), []);
      if (soldToday.has(c.symbol)) return (skipped.push({ symbol: c.symbol, why: "sold today" }), []);
      const e = exits(c.limit, c.atr);
      if (account == null) return [{ c, qty: null as number | null, room: true, ...e }];
      const qty = slots > 0 && cash > 0 ? shares(account, c.limit, c.atr, cash) : 0;
      if (qty <= 0) return [{ c, qty: 0, room: false, ...e }];
      cash -= qty * c.limit;
      slots -= 1;
      return [{ c, qty, room: true, ...e }];
    });
    return { rows, skipped, last };
  }, [res, open, positions, account, t.date, lastSignals]);

  const status = !sessionToday
    ? "The market is closed today (weekend or holiday), or today's session hasn't started. No limit-on-close orders yet."
    : t.hm < 1530
      ? "Early look. Scan again at 3:30 pm."
      : t.hm <= 1545
        ? "Place these limit-on-close orders now."
        : "Too late for new orders today.";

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
    const row = { symbol: form.symbol.trim().toUpperCase(), bought: form.date, entry_price: price, shares: qty, atr };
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
              <AmountInput id="acct" value={accountInput} onValueChange={setAccountInput} allowDecimal={false} className="w-44" placeholder="e.g. 1000000" />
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

      {/* Today's orders */}
      <Card>
        <CardHeader>
          <CardTitle className="font-['Space_Grotesk']">Today's orders</CardTitle>
          <CardDescription className="font-medium text-foreground">{status}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!res ? (
            <p className="text-sm text-muted-foreground">No scan yet. Press Scan now.</p>
          ) : !sessionToday ? null : account == null ? (
            <p className="text-sm text-amber-700 dark:text-amber-400">Enter your account size above to see share quantities.</p>
          ) : null}
          {res && sessionToday && (
            <>
              {!res.candidates.some((c) => c.qualifies) && <p className="font-medium">No trades today</p>}
              {orders.rows.length > 0 && (
                <div className="overflow-x-auto">
                  <Table className="min-w-[1100px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                    <TableHeader>
                      <TableRow>
                        <TableHead>Symbol</TableHead>
                        <TableHead className="text-right">Price now</TableHead>
                        <TableHead className="text-right">IBS</TableHead>
                        <TableHead className="text-right">RSI(2)</TableHead>
                        <TableHead className="text-right">Last week RSI(2)</TableHead>
                        <TableHead className="text-right">Limit price</TableHead>
                        <TableHead className="text-right">Shares</TableHead>
                        <TableHead className="text-right">Dollars needed</TableHead>
                        <TableHead className="text-right">Est. target</TableHead>
                        <TableHead className="text-right">Est. stop</TableHead>
                        <TableHead>Order to copy</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {orders.rows.map(({ c, qty, room, target, stop }) => {
                        const ticket = qty ? `BUY ${shareCount(qty)} ${c.symbol}, limit-on-close at $${c.limit.toFixed(2)}` : "";
                        return (
                          <TableRow key={c.symbol}>
                            <TableCell>
                              <div className="font-semibold">{c.symbol}</div>
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge variant={c.qualifies ? "default" : "outline"}>{c.qualifies ? "Signal now" : "Close to a signal"}</Badge>
                                <span className="text-xs text-muted-foreground">{c.book}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{usd(c.price)}</TableCell>
                            <TableCell className="text-right tabular-nums">{num(c.ibs)}</TableCell>
                            <TableCell className="text-right tabular-nums">{num(c.rsi2, 1)}</TableCell>
                            <TableCell className="text-right tabular-nums">{num(c.wk, 1)}</TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">{usd(c.limit)}</TableCell>
                            {!room ? (
                              <TableCell colSpan={2} className="text-right text-muted-foreground">No room</TableCell>
                            ) : (
                              <>
                                <TableCell className="text-right font-semibold tabular-nums">{qty == null ? "—" : shareCount(qty)}</TableCell>
                                <TableCell className="text-right tabular-nums">{qty == null ? "—" : usd(qty * c.limit)}</TableCell>
                              </>
                            )}
                            <TableCell className="text-right tabular-nums text-green-600">{usd(target)}</TableCell>
                            <TableCell className="text-right tabular-nums text-red-600">{usd(stop)}</TableCell>
                            <TableCell>
                              {ticket ? (
                                <div className="flex items-center gap-1">
                                  <code className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs">{ticket}</code>
                                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => void copy(ticket)} aria-label={`Copy order for ${c.symbol}`}>
                                    <Copy className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setForm({
                                    mode: "buy", symbol: c.symbol, price: c.limit.toFixed(2), shares: qty ? String(qty) : "", date: t.date, atr: String(Number(c.atr.toFixed(4))),
                                  })
                                }
                              >
                                I bought this
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              {orders.skipped.length > 0 && (
                <p className="text-xs text-muted-foreground">Skipped: {orders.skipped.map((s) => `${s.symbol} (${s.why})`).join(", ")}</p>
              )}
            </>
          )}
          {res && lastSignals && (
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">
                Signals from the {lastSignals.day} close: {lastSignals.list.length ? lastSignals.list.map((x) => x.symbol).join(", ") : "none"}.
              </p>
              {!res.preliminary && lastSignals.day === res.session && res.candidates.some((c) => !c.qualifies) && (
                <p className="text-xs text-muted-foreground">
                  Close but didn't qualify at the close (not a trade):{" "}
                  {res.candidates
                    .filter((c) => !c.qualifies)
                    .map((c) => `${c.symbol} (IBS ${num(c.ibs)}, needed below ${c.book === "ETF" ? R.ibsEtf : R.ibsStock})`)
                    .join(" · ")}
                </p>
              )}
              {lastSignals.list.length > 0 && (
                <>
                  <p className="text-sm text-muted-foreground">
                    The model bought these at the {lastSignals.day} close. If you missed the close, you can still buy pre-market or during the next
                    session, but only at or below the signal price. If it trades above, skip it. Not valid after the next session's 4 pm close.
                  </p>
                  {orders.last.length > 0 && (
                    <div className="overflow-x-auto">
                      <Table className="min-w-[1000px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
                        <TableHeader>
                          <TableRow>
                            <TableHead>Symbol</TableHead>
                            <TableHead className="text-right">Signal price (max buy)</TableHead>
                            <TableHead className="text-right">IBS</TableHead>
                            <TableHead className="text-right">RSI(2)</TableHead>
                            <TableHead className="text-right">Shares</TableHead>
                            <TableHead className="text-right">Dollars needed</TableHead>
                            <TableHead className="text-right">Est. target</TableHead>
                            <TableHead className="text-right">Est. stop</TableHead>
                            <TableHead>Order to copy</TableHead>
                            <TableHead />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {orders.last.map(({ x, qty, room, target, stop }) => {
                            const ticket = qty ? `BUY ${shareCount(qty)} ${x.symbol}, limit $${x.limit.toFixed(2)}, pre-market allowed, day order` : "";
                            return (
                              <TableRow key={x.symbol}>
                                <TableCell>
                                  <div className="font-semibold">{x.symbol}</div>
                                  <div className="flex flex-wrap items-center gap-1">
                                    <Badge>Qualified {lastSignals.day}</Badge>
                                    <span className="text-xs text-muted-foreground">{x.book}</span>
                                  </div>
                                </TableCell>
                                <TableCell className="text-right font-semibold tabular-nums">{usd(x.limit)}</TableCell>
                                <TableCell className="text-right tabular-nums">{x.ibs == null ? "—" : num(x.ibs)}</TableCell>
                                <TableCell className="text-right tabular-nums">{x.rsi2 == null ? "—" : num(x.rsi2, 1)}</TableCell>
                                {!room ? (
                                  <TableCell colSpan={2} className="text-right text-muted-foreground">No room</TableCell>
                                ) : (
                                  <>
                                    <TableCell className="text-right font-semibold tabular-nums">{qty == null ? "—" : shareCount(qty)}</TableCell>
                                    <TableCell className="text-right tabular-nums">{qty == null ? "—" : usd(qty * x.limit)}</TableCell>
                                  </>
                                )}
                                <TableCell className="text-right tabular-nums text-green-600">{usd(target)}</TableCell>
                                <TableCell className="text-right tabular-nums text-red-600">{usd(stop)}</TableCell>
                                <TableCell>
                                  {ticket ? (
                                    <div className="flex items-center gap-1">
                                      <code className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs">{ticket}</code>
                                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => void copy(ticket)} aria-label={`Copy order for ${x.symbol}`}>
                                        <Copy className="h-3.5 w-3.5" />
                                      </Button>
                                    </div>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">—</span>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() =>
                                      setForm({
                                        mode: "buy", symbol: x.symbol, price: x.limit.toFixed(2), shares: qty ? String(qty) : "", date: lastSignals.day, atr: String(Number(x.atr.toFixed(4))),
                                      })
                                    }
                                  >
                                    I bought this
                                  </Button>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Enter your real fill price when you record it. The buy date is set to the signal day so the day count and exits match the model.
                  </p>
                </>
              )}
            </div>
          )}
          {res && res.stale.length > 0 && (
            <p className="text-xs text-muted-foreground">Not on today's session: {res.stale.join(", ")}</p>
          )}
        </CardContent>
      </Card>

      <AllStocks res={res} onRefreshed={load} toast={toast} />

      {/* My positions */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="font-['Space_Grotesk']">My positions</CardTitle>
            <Button size="sm" variant="outline" onClick={() => setForm({ mode: "buy", symbol: "", price: "", shares: "", date: t.date, atr: "" })}>
              Add a position
            </Button>
          </div>
          <CardDescription>Place the target as a good-till-cancelled limit sell for regular hours only, not pre-market.</CardDescription>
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
                    <TableHead>Action</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {open.map((p) => {
                    const rows = states.get(p.symbol);
                    const st = rows ? positionStatus(rows, p.bought, p.entry_price, p.atr) : null;
                    const e = st ?? exits(p.entry_price, p.atr);
                    const pl = st ? (st.price - p.entry_price) * p.shares : null;
                    const alert = st && st.action !== "Hold";
                    return (
                      <TableRow key={p.id} className={alert ? "bg-amber-500/10" : undefined}>
                        <TableCell className="font-semibold">{p.symbol}</TableCell>
                        <TableCell>{p.bought}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.entry_price)}</TableCell>
                        <TableCell className="text-right tabular-nums">{shareCount(p.shares)}</TableCell>
                        <TableCell className="text-right tabular-nums">{st ? st.days : "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{st ? usd(st.price) : "—"}</TableCell>
                        <TableCell className={`text-right tabular-nums ${pl == null ? "" : pl >= 0 ? "text-green-600" : "text-red-600"}`}>
                          {pl == null ? "—" : `${usd(pl)} (${pct(st!.price / p.entry_price - 1)})`}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{usd(e.target)}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(e.stop)}</TableCell>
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
                              onClick={() => setForm({ mode: "edit", id: p.id, symbol: p.symbol, price: String(p.entry_price), shares: String(p.shares), date: p.bought, atr: String(p.atr) })}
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

      <PastTrades open={res?.open ?? []} positions={positions} onEdit={(p) => setForm({ mode: "edit", id: p.id, symbol: p.symbol, price: String(p.entry_price), shares: String(p.shares), date: p.bought, atr: String(p.atr) })} onDelete={(p) => void removePosition(p)} />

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
                {Number(form.price) > 0 && Number(form.atr) > 0 && (
                  <div className="text-xs text-muted-foreground">
                    Target {usd(exits(Number(form.price), Number(form.atr)).target)}
                    <br />
                    Stop {usd(exits(Number(form.price), Number(form.atr)).stop)}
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
const AllStocks = ({ res, onRefreshed, toast }: { res: ScanResult | undefined; onRefreshed: () => Promise<void>; toast: ToastFn }) => {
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
      <Table className="min-w-[760px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
        <TableHeader>
          <TableRow>
            <TableHead>Symbol</TableHead>
            <TableHead className="text-right">Price</TableHead>
            <TableHead className="text-right">IBS</TableHead>
            <TableHead className="text-right">RSI(2)</TableHead>
            <TableHead className="text-right">Last week RSI(2)</TableHead>
            <TableHead>Signal</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((o) => (
            <TableRow key={o.symbol}>
              <TableCell className="font-semibold">
                {o.symbol} <span className="text-xs font-normal text-muted-foreground">{o.book}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{usd(o.price)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.ibs)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.rsi2, 1)}</TableCell>
              <TableCell className="text-right tabular-nums">{num(o.wk, 1)}</TableCell>
              <TableCell>
                <Badge variant={o.qualifies ? "default" : "outline"}>{o.qualifies ? "Signal now" : "Close to a signal"}</Badge>
              </TableCell>
              <TableCell className="text-sm">
                {o.group === "other" ? (
                  <span className="text-muted-foreground">View only: not traded</span>
                ) : o.tradable ? (
                  <span className="font-medium text-primary">In Today's orders</span>
                ) : (
                  <span className="text-muted-foreground">Not in today's top picks</span>
                )}
              </TableCell>
            </TableRow>
          ))}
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
          You trade only the S&amp;P 500 and the 20 ETFs. Other stocks are shown for information only.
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
      return x;
    },
    [from, sym, outcome],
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
    let alive = true;
    void (async () => {
      const all: number[] = [];
      for (let a = 0; ; a += 1000) {
        const { data, error: e } = await filtered("net_return, bought, symbol")
          .order("bought")
          .order("symbol")
          .range(a, a + 999);
        if (e) {
          if (alive) setError(e.message);
          return;
        }
        all.push(...((data ?? []) as unknown as { net_return: number | null }[]).map((r) => Number(r.net_return ?? 0)));
        if (!data || data.length < 1000) break;
      }
      if (alive) setSummary(summarize(all));
    })();
    return () => {
      alive = false;
    };
  }, [loadPage, filtered]);

  const openRows = open.filter(
    (o) => (!from || o.bought >= from) && (!sym || o.symbol === sym) && (outcome === "all" || (outcome === "win" ? o.ret > 0 : o.ret <= 0)),
  );

  // My own closed positions, after commission.
  const mine = positions
    .filter((p) => p.sold && p.sell_price != null)
    .filter((p) => (!from || p.bought >= from) && (!sym || p.symbol === sym))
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
            <div className="overflow-x-auto">
              <Table className="min-w-[800px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Bought</TableHead>
                    <TableHead className="text-right">Buy price</TableHead>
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
                      <TableCell>{o.bought}</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(o.buy)}</TableCell>
                      <TableCell>—</TableCell>
                      <TableCell className="text-right tabular-nums">{usd(o.sell)} now</TableCell>
                      <TableCell className="text-right tabular-nums">{o.days}</TableCell>
                      <TableCell className={`text-right tabular-nums ${o.ret >= 0 ? "text-green-600" : "text-red-600"}`}>{pct(o.ret)}</TableCell>
                      <TableCell><Badge variant="outline">Open</Badge></TableCell>
                    </TableRow>
                  ))}
                  {rows.map((r) => {
                    const ret = r.net_return == null ? null : Number(r.net_return);
                    return (
                      <TableRow key={`${r.symbol}-${r.bought}`}>
                        <TableCell className="font-semibold">{r.symbol}</TableCell>
                        <TableCell>{r.bought}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(Number(r.buy_price))}</TableCell>
                        <TableCell>{r.sold ?? "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.sell_price == null ? "—" : usd(Number(r.sell_price))}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.days ?? "—"}</TableCell>
                        <TableCell className={`text-right tabular-nums ${ret == null ? "" : ret > 0 ? "text-green-600" : "text-red-600"}`}>{pct(ret)}</TableCell>
                        <TableCell className="text-sm">{r.exit_reason ?? "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                  {!busy && rows.length === 0 && openRows.length === 0 && (
                    <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground">No trades for this filter.</TableCell></TableRow>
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
                        <TableCell className="font-semibold">{p.symbol}</TableCell>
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
