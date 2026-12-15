// Dip Desk: Connors RSI + Big Drop limit-buy card and the strategy guide. Rules live in src/lib/wdsEngine.ts; this file only shows them.
import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronDown, Copy } from "lucide-react";
import { R, shares, type ConnorsOrder, type Kind } from "@/lib/wdsEngine";
import { num, shareCount, usd } from "@/lib/dipDesk";

const TABLE = "[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap";

export const KIND_LABEL: Record<Kind, string> = { WDS: "WDS", Connors: "Connors", BigDrop: "Big Drop" };

/** Strategy badge used across the Dip Desk page. */
export const StrategyBadge = ({ kind, className }: { kind: Kind; className?: string }) => (
  <Badge
    variant={kind === "WDS" ? "outline" : kind === "Connors" ? "default" : "secondary"}
    className={`${kind === "BigDrop" ? "bg-amber-500/15 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20" : ""} ${className ?? ""}`}
  >
    {KIND_LABEL[kind]}
  </Badge>
);

interface Props {
  orders: ConnorsOrder[];
  active: ConnorsOrder[];
  freeSlots: number | null;
  preliminary: boolean;
  spyRsi2: number | null;
  account: number | null;
  freeCash: number;
  onCopy: (text: string) => void;
  onBought: (o: ConnorsOrder, qty: number | null, fillDay: "today" | "next") => void;
}

/** Sizes the rows that can be placed, in the engine's order (Connors first, then Big Drop). */
function sized(orders: ConnorsOrder[], account: number | null, freeCash: number) {
  let cash = freeCash;
  return orders.map((o) => {
    if (!o.place || account == null) return { o, qty: null as number | null };
    const qty = cash > 0 ? shares(account, o.limit, o.atr, cash) : 0;
    cash -= qty * o.limit;
    return { o, qty };
  });
}

const signalText = (o: ConnorsOrder) =>
  o.kind === "BigDrop" ? `${(o.move * 100).toFixed(1)}%` : `CRSI ${num(o.crsi, 1)}`;

const OrderTable = ({ rows, onCopy, onBought, fillDay }: {
  rows: { o: ConnorsOrder; qty: number | null }[];
  onCopy: Props["onCopy"];
  onBought: Props["onBought"];
  fillDay: "today" | "next";
}) => (
  <div className="overflow-x-auto">
    <Table className={`min-w-[1150px] ${TABLE}`}>
      <TableHeader>
        <TableRow>
          <TableHead>Strategy</TableHead>
          <TableHead>Symbol</TableHead>
          <TableHead className="text-right">Signal</TableHead>
          <TableHead className="text-right">Close</TableHead>
          <TableHead className="text-right">Limit buy</TableHead>
          <TableHead className="text-right">Sell target if filled at the limit</TableHead>
          <TableHead className="text-right">Sell by day</TableHead>
          <TableHead className="text-right">Shares</TableHead>
          <TableHead>Order to copy</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ o, qty }) => {
          const ticket = o.place && qty ? `BUY ${shareCount(qty)} ${o.symbol}, limit $${o.limit.toFixed(2)}, DAY order (regular hours)` : "";
          return (
            <TableRow key={`${o.kind}-${o.symbol}`} className={o.place ? undefined : "opacity-50"}>
              <TableCell><StrategyBadge kind={o.kind} /></TableCell>
              <TableCell>
                <span className="font-semibold">{o.symbol}</span> <span className="text-xs text-muted-foreground">{o.book}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{signalText(o)}</TableCell>
              <TableCell className="text-right tabular-nums">{usd(o.close)}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{usd(o.limit)}</TableCell>
              <TableCell className="text-right tabular-nums text-green-600">{usd(o.target)}</TableCell>
              <TableCell className="text-right tabular-nums">Day {o.maxDays}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{o.place ? (qty == null ? "—" : shareCount(qty)) : "—"}</TableCell>
              <TableCell>
                {!o.place ? (
                  <span className="text-sm text-muted-foreground">Only if a slot frees up</span>
                ) : ticket ? (
                  <div className="flex items-center gap-1">
                    <code className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs">{ticket}</code>
                    <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => onCopy(ticket)} aria-label={`Copy order for ${o.symbol}`}>
                      <Copy className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">{qty === 0 ? "No cash left" : "—"}</span>
                )}
              </TableCell>
              <TableCell>
                <Button size="sm" variant="outline" onClick={() => onBought(o, qty, fillDay)}>
                  I bought this
                </Button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  </div>
);

export const ConnorsCard = ({ orders, active, freeSlots, preliminary, spyRsi2, account, freeCash, onCopy, onBought }: Props) => {
  const next = sized(orders, account, freeCash);
  const working = sized(active, account, freeCash);
  return (
    <>
      {active.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="font-['Space_Grotesk']">Working today (placed this morning)</CardTitle>
            <CardDescription>Connors RSI and Big Drop DAY limit buys from the previous close. If one fills, press I bought this.</CardDescription>
          </CardHeader>
          <CardContent>
            <OrderTable rows={working} onCopy={onCopy} onBought={onBought} fillDay="today" />
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="font-['Space_Grotesk']">Limit buys for the next session (Connors RSI + Big Drop)</CardTitle>
            {preliminary && <Badge variant="outline">Preliminary: final after 4:15 pm</Badge>}
          </div>
          <CardDescription className="font-medium text-foreground">
            {freeSlots == null ? "Scan to see free slots." : `${freeSlots} of ${R.slots} slots free`}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {account == null && orders.length > 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-400">Enter your account size above to see share quantities.</p>
          )}
          {orders.length === 0 ? (
            <p className="font-medium">
              No Connors RSI or Big Drop signal today.
              {spyRsi2 != null && spyRsi2 >= R.crSpyMax && ` (Connors needs the market oversold: SPY RSI(2) is ${num(spyRsi2, 1)}.)`}
            </p>
          ) : (
            <OrderTable rows={next} onCopy={onCopy} onBought={onBought} fillDay="next" />
          )}
          <p className="text-sm text-muted-foreground">
            Place these after 4:15 pm or before the next open, as DAY limit orders. Most won't fill. When one fills, press{" "}
            <strong className="text-foreground">I bought this</strong>, then put in a good-till-cancelled sell limit at the target My positions shows
            (Connors: fill + 0.3 x ATR, sell at the close of day 5; Big Drop: fill + 0.2 x ATR, sell at the close of day 10). There is no stop.
          </p>
        </CardContent>
      </Card>
    </>
  );
};

// ---------- guide (content as given by the owner, 15 Dec 2026) ----------
const RULES: [string, string, string][] = [
  ["Universe", "S&P 500 stocks + the 20 WDS ETFs, price above $5, more than $20M traded on the signal day (ETFs exempt)", "Same"],
  ["Signal at the close", "Connors RSI < 10 and SPY's daily RSI(2) < 30", "The stock closed more than 5% below yesterday's close and is above its 200-day SMA"],
  ["Buy (next session)", "DAY limit 6% below the signal close", "DAY limit 4% below the signal close"],
  ["Fill", "If it opens below the limit, the fill is the open. Unfilled orders expire.", "Same"],
  ["Sell target (fixed, GTC, regular hours)", "Fill + 0.3 x ATR(14)", "Fill + 0.2 x ATR(14)"],
  ["Same day", "Fills and closes at or above the target: sell at the close", "Same"],
  ["Time limit", "Sell at the close of day 5", "Sell at the close of day 10"],
  ["Stop", "None", "None"],
];
const BACKTEST_HEAD = ["All three", "WDS + Connors", "WDS alone", "Connors alone", "Big Drop alone"];
const BACKTEST: string[][] = [
  ["Return a year", "13.7%", "7.3%", "3.5%", "4.1%", "7.9%"],
  ["Worst fall", "-8.1%", "-8.4%", "-7.5%", "-2.8%", "-8.8%"],
  ["Win rate", "94.5%", "95.5%", "96.0%", "91.7%", "92.4%"],
  ["Trades a month", "18.5", "13.2", "12.0", "1.5", "6.7"],
  ["Positive years", "20 of 20", "18 of 20", "18 of 20", "19 of 20", "20 of 20"],
  ["Worst year", "+2.2%", "-0.6%", "-1.6%", "-0.6%", "+0.4%"],
  ["Longest losing streak", "4", "5", "2", "5", "5"],
];
const WINDOWS_HEAD = ["All three", "WDS + Connors", "Big Drop alone"];
const WINDOWS: string[][] = [
  ["Last month", "+$3,054", "+$38,136", "-$20,744"],
  ["Last 3 months", "+$28,652", "+$46,298", "-$1,648"],
  ["Last 6 months", "+$185,399", "+$83,808", "+$138,527"],
  ["Last 1 year", "+$458,170", "+$122,320", "+$365,696"],
  ["Last 2 years", "+$684,350", "+$173,410", "+$531,267"],
  ["Last 5 years", "+$1,283,422", "+$508,425", "+$696,866"],
  ["Last 10 years", "+$3,188,632", "+$919,596", "+$1,692,882"],
];
const YEARS: [string, string][] = [
  ["2007", "6.6"], ["2008", "46.8"], ["2009", "16.8"], ["2010", "17.2"], ["2011", "12.3"], ["2012", "4.2"], ["2013", "6.9"],
  ["2014", "2.2"], ["2015", "5.9"], ["2016", "6.7"], ["2017", "9.8"], ["2018", "10.6"], ["2019", "7.9"], ["2020", "24.3"],
  ["2021", "12.8"], ["2022", "11.3"], ["2023", "8.0"], ["2024", "12.3"], ["2025", "17.2"], ["2026", "43.0"],
];

const Grid = ({ first, head, rows }: { first: string; head: string[]; rows: string[][] }) => (
  <div className="overflow-x-auto">
    <Table className={`min-w-[640px] ${TABLE}`}>
      <TableHeader>
        <TableRow>
          <TableHead>{first}</TableHead>
          {head.map((h) => <TableHead key={h} className="text-right">{h}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(([a, ...rest]) => (
          <TableRow key={a}>
            <TableCell className="font-medium">{a}</TableCell>
            {rest.map((v, i) => (
              <TableCell key={i} className={`text-right tabular-nums ${v.startsWith("-") ? "text-red-600" : ""}`}>{v}</TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
);

export const ConnorsGuide = () => {
  const [open, setOpen] = useState(false);
  return (
    <Card>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CardHeader className="py-4">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex w-full items-center justify-between text-left" aria-expanded={open}>
              <CardTitle className="font-['Space_Grotesk']">Strategy guide</CardTitle>
              <ChevronDown className={`h-5 w-5 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-5 text-sm">
            <section className="space-y-1">
              <h3 className="font-semibold">The three strategies, one account</h3>
              <p>All three buy US stocks after a sharp drop and sell on a small bounce:</p>
              <ul className="list-disc space-y-1 pl-5">
                <li><strong>WDS</strong> buys at the close when a stock closes at the bottom of its day during a weekly pullback.</li>
                <li>
                  <strong>Connors RSI</strong> buys an extremely oversold stock (Connors RSI under 10) on a day the whole market is oversold (SPY RSI(2)
                  under 30), only if it drops another 6% the next day.
                </li>
                <li>
                  <strong>Big Drop</strong> buys a stock in an uptrend (above its 200-day average) that fell more than 5% in a day, only if it drops another
                  4% the next day.
                </li>
              </ul>
              <p>They share 8 position slots.</p>
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">The rules</h3>
              <p>
                <strong>Connors RSI</strong> (by Larry Connors), 0-100 = the average of: (1) RSI(3) of the closing price, (2) RSI(3) of the up/down streak
                (days in a row up = +1, +2...; down = -1, -2...; unchanged = 0), (3) percent rank of today's 1-day % change among the previous 100 days.
              </p>
              <div className="overflow-x-auto">
                <Table className="min-w-[640px]">
                  <TableHeader>
                    <TableRow>
                      <TableHead />
                      <TableHead>Connors RSI</TableHead>
                      <TableHead>Big Drop</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {RULES.map(([a, b, c]) => (
                      <TableRow key={a}>
                        <TableCell className="font-medium">{a}</TableCell>
                        <TableCell>{b}</TableCell>
                        <TableCell>{c}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  <strong>Order of the limit orders:</strong> Connors first (lowest Connors RSI), then Big Drop (lowest daily RSI(2)). One order per stock: if
                  a stock is in both, only the Connors order counts.
                </li>
                <li>
                  <strong>Slots:</strong> all three strategies together hold at most 8 positions, one per symbol. Limit orders fill during the day, so they
                  take free slots before the WDS close buys.
                </li>
                <li><strong>Size:</strong> same as WDS.</li>
              </ul>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">How to trade Connors RSI and Big Drop</h3>
              <ol className="list-decimal space-y-1 pl-5">
                <li>After 4:15 pm New York (or before the next open): place a DAY limit buy at the "Limit buy" price for each row marked "place". Most won't fill. That's normal.</li>
                <li>If one fills: press <strong>I bought this</strong>, then place a good-till-cancelled sell limit at the target shown in My positions.</li>
                <li>If it isn't sold by its last day (Connors day 5, Big Drop day 10): sell at the close (market-on-close).</li>
                <li>No stop.</li>
              </ol>
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Backtest: $1,000,000, 2007 to 27 Nov 2026, costs and 1.5%/month interest included</h3>
              <Grid first="" head={BACKTEST_HEAD} rows={BACKTEST} />
              <p className="text-muted-foreground">With stricter fills (the limit only fills if the price trades 0.25% through it), all three made 12.1% a year.</p>
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Recent windows (fresh $1M each)</h3>
              <Grid first="Window" head={WINDOWS_HEAD} rows={WINDOWS} />
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Every year, all three (%)</h3>
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4 md:grid-cols-5">
                {YEARS.map(([y, v]) => (
                  <div key={y} className="flex justify-between border-b py-1 tabular-nums">
                    <span className="text-muted-foreground">{y}</span>
                    <span className={v.startsWith("-") ? "text-red-600" : "text-green-600"}>{v}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">Risks</h3>
              <ul className="list-disc space-y-1 pl-5">
                <li>Losers are much bigger than winners: one loss wipes out about 5-10 wins.</li>
                <li>Big Drop lost money in the last month and the last 3 months (SNDK, MRVL and DDOG fell about 25% in 10 days in late Oct to Nov 2026).</li>
                <li>The stock list is today's S&amp;P 500, so stocks that crashed out are missing, and real results may be lower.</li>
                <li>Fills can be worse than in the backtest.</li>
                <li>Yahoo prices sometimes contain errors.</li>
                <li>Not financial advice. The page shows signals only.</li>
              </ul>
            </section>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
};
