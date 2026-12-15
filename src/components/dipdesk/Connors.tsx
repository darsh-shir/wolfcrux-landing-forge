// Dip Desk: Connors RSI limit-buy card and guide. Rules live in src/lib/wdsEngine.ts; this file only shows them.
import { useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronDown, Copy } from "lucide-react";
import { R, shares, type ConnorsOrder } from "@/lib/wdsEngine";
import { num, shareCount, usd } from "@/lib/dipDesk";

const TABLE = "[&_td]:whitespace-nowrap [&_th]:whitespace-nowrap";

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

/** Sizes the rows that can be placed, lowest Connors RSI first, like the engine. */
function sized(orders: ConnorsOrder[], account: number | null, freeCash: number) {
  let cash = freeCash;
  return orders.map((o) => {
    if (!o.place || account == null) return { o, qty: null as number | null };
    const qty = cash > 0 ? shares(account, o.limit, o.atr, cash) : 0;
    cash -= qty * o.limit;
    return { o, qty };
  });
}

const OrderTable = ({ rows, onCopy, onBought, fillDay }: {
  rows: { o: ConnorsOrder; qty: number | null }[];
  onCopy: Props["onCopy"];
  onBought: Props["onBought"];
  fillDay: "today" | "next";
}) => (
  <div className="overflow-x-auto">
    <Table className={`min-w-[1000px] ${TABLE}`}>
      <TableHeader>
        <TableRow>
          <TableHead>Symbol</TableHead>
          <TableHead className="text-right">Connors RSI</TableHead>
          <TableHead className="text-right">Close</TableHead>
          <TableHead className="text-right">Limit buy</TableHead>
          <TableHead className="text-right">Sell target if filled at the limit</TableHead>
          <TableHead className="text-right">Shares</TableHead>
          <TableHead>Order to copy</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ o, qty }) => {
          const ticket = o.place && qty ? `BUY ${shareCount(qty)} ${o.symbol}, limit $${o.limit.toFixed(2)}, DAY order (regular hours)` : "";
          return (
            <TableRow key={o.symbol} className={o.place ? undefined : "opacity-50"}>
              <TableCell>
                <span className="font-semibold">{o.symbol}</span> <span className="text-xs text-muted-foreground">{o.book}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{num(o.crsi, 1)}</TableCell>
              <TableCell className="text-right tabular-nums">{usd(o.close)}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{usd(o.limit)}</TableCell>
              <TableCell className="text-right tabular-nums text-green-600">{usd(o.target)}</TableCell>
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
            <CardDescription>Connors RSI DAY limit buys from the previous close. If one fills, press I bought this.</CardDescription>
          </CardHeader>
          <CardContent>
            <OrderTable rows={working} onCopy={onCopy} onBought={onBought} fillDay="today" />
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="font-['Space_Grotesk']">Connors RSI: limit buys for the next session</CardTitle>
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
              {spyRsi2 != null && spyRsi2 >= R.crSpyMax
                ? `No Connors RSI orders: the market isn't oversold (SPY RSI(2) is ${num(spyRsi2, 1)}).`
                : "No Connors RSI signal today."}
            </p>
          ) : (
            <OrderTable rows={next} onCopy={onCopy} onBought={onBought} fillDay="next" />
          )}
          <p className="text-sm text-muted-foreground">
            Place these after 4:15 pm or before the next open, as DAY limit orders. Most won't fill: they only fill if the stock drops another 6%. When
            one fills, use <strong className="text-foreground">I bought this</strong>, then put in a good-till-cancelled sell limit at fill price + 0.3 x ATR
            (the page shows it). If it isn't sold after 5 trading days, sell at the close. There is no stop.
          </p>
        </CardContent>
      </Card>
    </>
  );
};

// ---------- guide (content as given by the owner) ----------
const BACKTEST: [string, string, string, string][] = [
  ["Return a year", "7.3%", "3.5%", "4.1%"],
  ["$1M became", "$4.04M", "$1.99M", "$2.20M"],
  ["Worst fall", "-8.4%", "-7.5%", "-2.8%"],
  ["Win rate", "95.5%", "96.0%", "91.7%"],
  ["Trades a month", "13.2", "12.0", "1.5"],
  ["Positive years", "18 of 20", "18 of 20", "19 of 20"],
  ["Longest losing streak", "5", "2", "5"],
  ["Average win / loss", "+$1,926 / -$19,498", "+$886 / -$12,599", "+$4,614 / -$9,766"],
];
const WINDOWS: [string, string, string, string][] = [
  ["Last month", "+$38,136", "+$14,885", "+$22,899"],
  ["Last 3 months", "+$46,298", "+$20,920", "+$24,881"],
  ["Last 6 months", "+$83,808", "+$44,904", "+$37,431"],
  ["Last 1 year", "+$122,320", "+$73,270", "+$46,092"],
  ["Last 2 years", "+$173,410", "+$86,660", "+$80,191"],
  ["Last 5 years", "+$508,425", "+$282,490", "+$186,313"],
  ["Last 10 years", "+$919,596", "+$540,138", "+$270,366"],
];
const YEARS: [string, string][] = [
  ["2007", "5.2"], ["2008", "41.8"], ["2009", "5.3"], ["2010", "5.5"], ["2011", "10.6"], ["2012", "1.6"], ["2013", "4.0"],
  ["2014", "-0.6"], ["2015", "3.1"], ["2016", "6.1"], ["2017", "5.4"], ["2018", "-0.0"], ["2019", "4.2"], ["2020", "6.8"],
  ["2021", "9.2"], ["2022", "13.6"], ["2023", "6.2"], ["2024", "5.0"], ["2025", "6.0"], ["2026", "11.6"],
];

const ThreeCol = ({ first, rows }: { first: string; rows: [string, string, string, string][] }) => (
  <div className="overflow-x-auto">
    <Table className={`min-w-[560px] ${TABLE}`}>
      <TableHeader>
        <TableRow>
          <TableHead>{first}</TableHead>
          <TableHead className="text-right">WDS + Connors</TableHead>
          <TableHead className="text-right">WDS alone</TableHead>
          <TableHead className="text-right">Connors alone</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(([a, b, c, d]) => (
          <TableRow key={a}>
            <TableCell className="font-medium">{a}</TableCell>
            <TableCell className="text-right tabular-nums">{b}</TableCell>
            <TableCell className="text-right tabular-nums">{c}</TableCell>
            <TableCell className="text-right tabular-nums">{d}</TableCell>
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
              <CardTitle className="font-['Space_Grotesk']">Connors RSI guide</CardTitle>
              <ChevronDown className={`h-5 w-5 transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
          </CollapsibleTrigger>
        </CardHeader>
        <CollapsibleContent>
          <CardContent className="space-y-5 text-sm">
            <section className="space-y-2">
              <h3 className="font-semibold">The rules</h3>
              <p>
                <strong>Connors RSI</strong> (by Larry Connors), 0-100 = the average of: (1) RSI(3) of the closing price, (2) RSI(3) of the up/down streak
                (days in a row up = +1, +2...; down = -1, -2...; unchanged = 0), (3) percent rank of today's 1-day % change among the previous 100 days.
                Under 10 means extremely oversold on all three at once.
              </p>
              <div className="overflow-x-auto">
                <Table className={`min-w-[560px] ${TABLE.replace("[&_td]:whitespace-nowrap ", "")}`}>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Step</TableHead>
                      <TableHead>Rule</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[
                      ["Universe", "S&P 500 stocks and the 20 WDS ETFs, price above $5, more than $20M traded on the signal day (ETFs exempt)"],
                      ["Signal (at the close)", "Connors RSI < 10 and SPY's daily RSI(2) < 30 (market filter: the whole market must be oversold too)"],
                      ["Buy", "Next session: DAY limit buy 6% below the signal close, rounded down to the cent. If it opens below the limit, the fill is the open. Unfilled orders expire."],
                      ["Sell target", "Fill price + 0.3 x ATR(14) (signal-day ATR), good-till-cancelled, regular hours. Fixed: it doesn't rise with interest."],
                      ["Same-day exit", "Fills and closes at or above the target the same day: sell at the close"],
                      ["Time exit", "Not sold by the close of day 5: sell at the close"],
                      ["Stop", "None"],
                      ["Slots", "WDS + Connors together hold at most 8 positions, one per symbol. Connors limit orders fill during the day, so they take free slots before the WDS close buys. Lowest Connors RSI first."],
                      ["Size", "Same as WDS: shares(account, price, atr, freeCash)"],
                    ].map(([a, b]) => (
                      <TableRow key={a}>
                        <TableCell className="whitespace-nowrap font-medium">{a}</TableCell>
                        <TableCell>{b}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">What it is</h3>
              <p>
                Connors RSI buys an S&amp;P 500 stock that is extremely oversold (Connors RSI under 10) on a day the whole market is oversold too (SPY RSI(2)
                under 30). It only buys if the stock drops another 6% the next day, and sells on a small bounce (+0.3 ATR), usually within 0-2 days. It
                shares the 8 slots with the Weekly Dip Scalp.
              </p>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">How to trade it</h3>
              <ol className="list-decimal space-y-1 pl-5">
                <li>After 4:15 pm New York (or before the next open): place a DAY limit buy at the "Limit buy" price for each row marked "place". Most won't fill. That's normal.</li>
                <li>If one fills: press <strong>I bought this</strong>, then place a good-till-cancelled sell limit at fill price + 0.3 x ATR (shown in My positions).</li>
                <li>If it isn't sold by the close of day 5: sell at the close (market-on-close).</li>
                <li>No stop. If SPY's RSI(2) is 30 or higher, there are no Connors trades that day.</li>
              </ol>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">Example</h3>
              <p>
                On 14 Dec 2026, TFC closed at $41.16 with Connors RSI 2.9. Next day: limit buy at $38.69. If filled: sell limit at $39.06 (+0.3 x ATR $1.23).
                Not sold by day 5: sell at the close.
              </p>
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Backtest: $1,000,000, 2007 to 27 Nov 2026, costs and 1.5%/month interest included</h3>
              <ThreeCol first="" rows={BACKTEST} />
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Recent windows (fresh $1M each)</h3>
              <ThreeCol first="Window" rows={WINDOWS} />
            </section>

            <section className="space-y-2">
              <h3 className="font-semibold">Every year, both together (%)</h3>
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
              <h3 className="font-semibold">How the settings were chosen</h3>
              <p>
                We tested 14,400 combinations, chose using 2003-2014 only, and checked on 2015-2026. Stops of every size lowered the win rate and the profit,
                so there's no stop. The SPY filter made losers about a third smaller (worst loser -42% to -18%) and raised the win rate (92.4% to 94.9% on
                2015-2026).
              </p>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">Risks</h3>
              <ul className="list-disc space-y-1 pl-5">
                <li>One loss wipes out about 10 wins.</li>
                <li>The account once had 5 losses in a row.</li>
                <li>2008 produced much of Connors' profit.</li>
                <li>The stock list is today's S&amp;P 500, so stocks that crashed out are missing, and real results may be lower.</li>
                <li>Fills can be worse than in the backtest.</li>
                <li>Yahoo prices sometimes contain errors (for example NVDA +21.5% on 23 Nov 2026). Trust your broker's fills.</li>
                <li>Not financial advice. The page shows signals only.</li>
              </ul>
            </section>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
};
