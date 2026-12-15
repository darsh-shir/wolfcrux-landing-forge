// Dip Desk: one table layout for every trade of the day (WDS close buys and Connors RSI / Big Drop limit buys).
// Display only: prices, shares and targets come from the engine (src/lib/wdsEngine.ts) and the page.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ChevronDown, Copy } from "lucide-react";
import { shares, type ConnorsOrder, type Kind } from "@/lib/wdsEngine";
import { shareCount, usd } from "@/lib/dipDesk";
import { StrategyBadge } from "@/components/dipdesk/Connors";

export interface TradeRow {
  key: string;
  kind: Kind;
  symbol: string;
  book: string;
  /** short status tag under the symbol, e.g. "Signal now" */
  tag?: { label: string; strong: boolean };
  /** small grey line of signal details under the symbol */
  detail: string;
  buy: number;
  qty: number | null;
  /** replaces shares + cost, e.g. "No room" */
  noQty?: string;
  target: number;
  stop: number | null;
  sellBy: string;
  ticket: string;
  /** replaces the order + button cells, e.g. "Didn't qualify at the close" */
  note?: string;
  dim?: boolean;
  onBought?: () => void;
}

/** Phone layout: one card per trade, shares and target first. */
const TradeCards = ({ rows, onCopy }: { rows: TradeRow[]; onCopy: (t: string) => void }) => (
  <div className="space-y-2 md:hidden">
    {rows.map((r) => (
      <div key={r.key} className={`space-y-2 rounded-md border p-3 ${r.dim ? "opacity-50" : ""}`}>
        <div className="flex flex-wrap items-center gap-1.5">
          <StrategyBadge kind={r.kind} />
          <span className="font-semibold">{r.symbol}</span>
          <span className="text-xs text-muted-foreground">{r.book}</span>
          {r.tag && <Badge variant={r.tag.strong ? "default" : "outline"} className="px-1.5 py-0 text-[11px]">{r.tag.label}</Badge>}
        </div>
        <div className="grid grid-cols-3 gap-2 text-sm">
          <div><p className="text-xs text-muted-foreground">Buy price</p><p className="font-semibold tabular-nums">{usd(r.buy)}</p></div>
          <div><p className="text-xs text-muted-foreground">Shares</p><p className="font-bold tabular-nums">{r.noQty ?? (r.qty == null ? "—" : shareCount(r.qty))}</p></div>
          <div><p className="text-xs text-muted-foreground">Cost</p><p className="whitespace-nowrap tabular-nums">{r.noQty || r.qty == null ? "—" : usd(r.qty * r.buy, 0)}</p></div>
          <div><p className="text-xs text-muted-foreground">Sell target</p><p className="font-semibold tabular-nums text-green-600">{usd(r.target)}</p></div>
          <div><p className="text-xs text-muted-foreground">Stop</p><p className="tabular-nums text-red-600">{r.stop == null ? <span className="text-muted-foreground">None</span> : usd(r.stop)}</p></div>
          <div><p className="text-xs text-muted-foreground">Sell by</p><p className="tabular-nums">{r.sellBy}</p></div>
        </div>
        <p className="text-xs text-muted-foreground">{r.detail}</p>
        {r.note ? (
          <p className="text-sm font-medium text-muted-foreground">{r.note}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {r.ticket && (
              <div className="flex min-w-0 items-center gap-1">
                <code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs">{r.ticket}</code>
                <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" onClick={() => onCopy(r.ticket)} aria-label={`Copy order for ${r.symbol}`}>
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            {r.onBought && <Button size="sm" variant="outline" onClick={r.onBought}>I bought this</Button>}
          </div>
        )}
      </div>
    ))}
  </div>
);

export const TradeTable = ({ rows, onCopy }: { rows: TradeRow[]; onCopy: (t: string) => void }) => (
  <>
  <TradeCards rows={rows} onCopy={onCopy} />
  <div className="hidden overflow-x-auto rounded-md border md:block">
    <Table className="min-w-[960px] [&_td]:whitespace-nowrap [&_th]:whitespace-nowrap">
      <TableHeader>
        <TableRow className="bg-muted/40">
          <TableHead className="w-[96px]">Strategy</TableHead>
          <TableHead>Stock</TableHead>
          <TableHead className="text-right">Buy price</TableHead>
          <TableHead className="text-right">Shares</TableHead>
          <TableHead className="text-right">Cost</TableHead>
          <TableHead className="text-right">Sell target</TableHead>
          <TableHead className="text-right">Stop</TableHead>
          <TableHead className="text-right">Sell by</TableHead>
          <TableHead>Order to copy</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key} className={r.dim ? "opacity-50" : undefined}>
            <TableCell><StrategyBadge kind={r.kind} /></TableCell>
            <TableCell>
              <div className="flex items-center gap-1.5">
                <span className="font-semibold">{r.symbol}</span>
                <span className="text-xs text-muted-foreground">{r.book}</span>
                {r.tag && <Badge variant={r.tag.strong ? "default" : "outline"} className="px-1.5 py-0 text-[11px]">{r.tag.label}</Badge>}
              </div>
              <div className="max-w-[230px] whitespace-normal text-xs leading-snug text-muted-foreground">{r.detail}</div>
            </TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{usd(r.buy)}</TableCell>
            {r.noQty ? (
              <TableCell colSpan={2} className="text-right text-sm text-muted-foreground">{r.noQty}</TableCell>
            ) : (
              <>
                <TableCell className="text-right text-base font-bold tabular-nums">{r.qty == null ? "—" : shareCount(r.qty)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.qty == null ? "—" : usd(r.qty * r.buy)}</TableCell>
              </>
            )}
            <TableCell className="text-right font-semibold tabular-nums text-green-600">{usd(r.target)}</TableCell>
            <TableCell className="text-right tabular-nums text-red-600">{r.stop == null ? <span className="text-muted-foreground">None</span> : usd(r.stop)}</TableCell>
            <TableCell className="text-right tabular-nums">{r.sellBy}</TableCell>
            {r.note ? (
              <TableCell colSpan={2} className="text-sm font-medium text-muted-foreground">{r.note}</TableCell>
            ) : (
              <>
                <TableCell>
                  {r.ticket ? (
                    <div className="flex items-center gap-1">
                      <code className="whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs">{r.ticket}</code>
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => onCopy(r.ticket)} aria-label={`Copy order for ${r.symbol}`}>
                        <Copy className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell>
                  {r.onBought && (
                    <Button size="sm" variant="outline" onClick={r.onBought}>I bought this</Button>
                  )}
                </TableCell>
              </>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  </div>
  </>
);

/** One numbered part of the Today's trades box. Always shown, with a blank line when there's nothing. */
export const Section = ({ n, title, right, sub, empty, children }: {
  n: number; title: string; right?: React.ReactNode; sub?: React.ReactNode; empty?: string | null; children?: React.ReactNode;
}) => (
  <section className="space-y-2 border-t pt-4 first:border-t-0 first:pt-0">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-semibold">
        <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground">{n}</span>
        {title}
      </h3>
      {right}
    </div>
    {sub}
    {empty ? <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">{empty}</div> : children}
  </section>
);

/** Connors RSI / Big Drop orders as table rows, sized in the engine's order (Connors first, then Big Drop). */
export function limitRows(orders: ConnorsOrder[], account: number | null, freeCash: number, onBought: (o: ConnorsOrder, qty: number | null) => void): TradeRow[] {
  let cash = freeCash;
  return orders.map((o) => {
    let qty: number | null = null;
    if (o.place && account != null) {
      qty = cash > 0 ? shares(account, o.limit, o.atr, cash) : 0;
      cash -= qty * o.limit;
    }
    const ticket = o.place && qty ? `BUY ${shareCount(qty)} ${o.symbol}, limit $${o.limit.toFixed(2)}, DAY order (regular hours)` : "";
    return {
      key: `${o.kind}-${o.symbol}`,
      kind: o.kind,
      symbol: o.symbol,
      book: o.book,
      detail: o.kind === "BigDrop"
        ? `Fell ${(o.move * 100).toFixed(1)}% on the day · close ${usd(o.close)}`
        : `Connors RSI ${o.crsi == null ? "—" : o.crsi.toFixed(1)} · close ${usd(o.close)}`,
      buy: o.limit,
      qty,
      noQty: !o.place ? "Only if a slot frees up" : qty === 0 ? "No cash left" : undefined,
      target: o.target,
      stop: null,
      sellBy: `Day ${o.maxDays}`,
      ticket,
      dim: !o.place,
      onBought: () => onBought(o, qty),
    };
  });
}

/** Rows that can be placed now, with the waiting ones behind a button. */
export const WithWaiting = ({ rows, onCopy }: { rows: TradeRow[]; onCopy: (t: string) => void }) => {
  const [more, setMore] = useState(false);
  const now = rows.filter((r) => !r.dim), wait = rows.filter((r) => r.dim);
  return (
    <div className="space-y-2">
      {now.length > 0 ? (
        <TradeTable rows={now} onCopy={onCopy} />
      ) : (
        <div className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">No free slot: none of these can be placed now.</div>
      )}
      {wait.length > 0 && (
        <>
          <Button variant="ghost" size="sm" className="gap-1 px-2" onClick={() => setMore(!more)} aria-expanded={more}>
            <ChevronDown className={`h-4 w-4 transition-transform ${more ? "rotate-180" : ""}`} />
            {more ? "Hide" : "Show"} {wait.length} more that only count if a slot frees up
          </Button>
          {more && <TradeTable rows={wait} onCopy={onCopy} />}
        </>
      )}
    </div>
  );
};
