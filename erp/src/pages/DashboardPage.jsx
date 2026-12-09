/**
 * Business pulse: one screen for the owners. Where the month stands against
 * target and last month, what needs attention (ranked by money at stake), and
 * the patterns behind the numbers. Every figure comes from /reports/executive,
 * so the definitions live in one place on the server.
 */
import { Link, useSearchParams } from "react-router";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer, Cell,
} from "recharts";
import {
  AlertOctagon, AlertTriangle, AlertCircle, CheckCircle2, ChevronRight, RefreshCw,
  ArrowUpRight, ArrowDownRight, Settings, PackageX, ChevronLeft,
} from "lucide-react";
import LoadingSpinner from "@/components/shared/LoadingSpinner";
import { fetchExecutive } from "@/services/reports.service";

// ── formatting ───────────────────────────────────────────────────────────────
const kes = (v) => `KSh ${Math.round(v || 0).toLocaleString("en-KE")}`;
const kesShort = (v) => {
  const a = Math.abs(v || 0);
  if (a >= 1e6) return `${(v / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e3) return `${Math.round(v / 1e3)}k`;
  return String(Math.round(v || 0));
};
const monthName = (ym, month = "long") =>
  new Date(`${ym}-01T00:00:00`).toLocaleDateString("en-GB", { month, year: month === "long" ? "numeric" : undefined });
const dayName = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const currentMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const hourLabel = (h) => `${((h + 11) % 12) + 1}${h < 12 ? "am" : "pm"}`;
const PAYMENT_LABEL = { cash: "Cash", mpesa: "M-Pesa", card: "Card", bank: "Bank", bank_transfer: "Bank transfer", cheque: "Cheque" };

// Chart colours come from CSS variables, so they follow light and dark mode.
const SERIES = "var(--viz-series)";
const MUTED = "var(--color-surface-600)";
const GRID = "var(--color-surface-700)";
const AXIS = { fill: "var(--color-surface-400)", fontSize: 11 };

const SEVERITY = {
  critical: { label: "Critical", icon: AlertOctagon, color: "var(--viz-critical)" },
  serious: { label: "Serious", icon: AlertTriangle, color: "var(--viz-serious)" },
  warning: { label: "Watch", icon: AlertCircle, color: "var(--viz-warning)" },
};

// ── building blocks ──────────────────────────────────────────────────────────
// Solid surface: white on the grey page in light mode, slate in dark mode.
const SURFACE = "bg-surface-900 border border-surface-700/70 rounded-xl shadow-sm";

function Card({ title, subtitle, action, className = "", children }) {
  return (
    <section className={`${SURFACE} p-3 sm:p-4 min-w-0 ${className}`}>
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-white">{title}</h2>}
            {subtitle && <p className="text-xs text-surface-400 mt-0.5">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

function MoreLink({ to, children }) {
  return (
    <Link to={to} className="shrink-0 inline-flex items-center gap-0.5 text-xs text-primary-400 hover:underline">
      {children} <ChevronRight size={12} />
    </Link>
  );
}

function Tile({ label, value, children, to, className = "" }) {
  const body = (
    <>
      <p className="text-xs font-medium text-surface-400">{label}</p>
      <p className="text-xl sm:text-2xl font-bold text-white tabular-nums mt-1 break-words">{value}</p>
      <div className="mt-2 space-y-1 text-[11px] sm:text-xs text-surface-400">{children}</div>
    </>
  );
  const cls = `block ${SURFACE} p-3 sm:p-4 min-w-0 ${className}`;
  return to ? <Link to={to} className={`${cls} hover:border-primary-400/60 transition-colors`}>{body}</Link> : <div className={cls}>{body}</div>;
}

function Change({ value, suffix }) {
  if (value == null) return null;
  const up = value >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <p className="flex items-center gap-1">
      <Icon size={14} style={{ color: up ? "var(--viz-good)" : "var(--viz-critical)" }} aria-hidden />
      <span className="text-white font-medium tabular-nums">{up ? "+" : "−"}{Math.abs(value)}%</span>
      <span>{suffix}</span>
    </p>
  );
}

function ChartTip({ active, payload, render }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-xs shadow-lg space-y-0.5 text-white">
      {render(payload[0].payload)}
    </div>
  );
}

// ── sections ─────────────────────────────────────────────────────────────────
function Attention({ items }) {
  if (!items.length) {
    return (
      <Card>
        <div className="flex items-center gap-3">
          <CheckCircle2 size={20} style={{ color: "var(--viz-good)" }} aria-hidden />
          <div>
            <p className="text-sm font-semibold text-white">Nothing needs attention</p>
            <p className="text-xs text-surface-400">Sales, margin, voids, debts and stock are within bounds this month.</p>
          </div>
        </div>
      </Card>
    );
  }
  return (
    <Card title="Needs attention" subtitle="Most serious first, then by the money at stake">
      <ul className="divide-y divide-surface-700/60 -my-1">
        {items.map((a) => {
          const s = SEVERITY[a.severity] || SEVERITY.warning;
          const Icon = s.icon;
          return (
            <li key={a.title}>
              <Link to={a.link} className="flex items-start gap-3 py-3 group">
                <Icon size={18} className="shrink-0 mt-0.5" style={{ color: s.color }} aria-hidden />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white">
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-surface-400 mr-2">{s.label}</span>
                    <span className="font-medium">{a.title}</span>
                  </p>
                  <p className="text-xs text-surface-400 mt-0.5">{a.detail}</p>
                  {a.impact > 0 && (
                    <p className="sm:hidden text-xs text-white font-semibold tabular-nums mt-1">{kes(a.impact)} at stake</p>
                  )}
                </div>
                {a.impact > 0 && (
                  <div className="text-right shrink-0 hidden sm:block">
                    <p className="text-sm font-semibold text-white tabular-nums">{kes(a.impact)}</p>
                    <p className="text-[10px] text-surface-400">at stake</p>
                  </div>
                )}
                <ChevronRight size={16} className="shrink-0 mt-0.5 text-surface-500 group-hover:text-white" />
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function SalesTile({ d }) {
  const { sales, period } = d;
  const [y, m] = d.month.split("-").map(Number);
  const prevName = monthName(m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`, "short");
  const done = sales.target ? Math.min(100, (sales.amount / sales.target) * 100) : 0;
  const proj = sales.target ? Math.min(100, (sales.projected / sales.target) * 100) : 0;
  return (
    <Tile label="Sales" value={kes(sales.amount)} to="/sales" className="col-span-2 lg:col-span-1">
      <Change
        value={sales.growth}
        suffix={period.complete ? `vs ${prevName}` : `vs ${prevName} 1–${period.daysElapsed}`}
      />
      {sales.target ? (
        <>
          <div className="relative h-1.5 rounded-full bg-surface-700 mt-2" role="img"
            aria-label={`${Math.round(done)}% of target`}>
            <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${done}%`, background: SERIES }} />
            {!period.complete && (
              <div className="absolute -top-1 -bottom-1 w-0.5 bg-surface-300" style={{ left: `calc(${proj}% - 1px)` }}
                title="Projected month end" />
            )}
          </div>
          <p>
            {period.complete
              ? `${Math.round((sales.amount / sales.target) * 100)}% of the ${kesShort(sales.target)} target`
              : `On pace for ${kes(sales.projected)} · ${sales.projectedPctOfTarget}% of ${kesShort(sales.target)}`}
          </p>
        </>
      ) : (
        <p>No target set for this month</p>
      )}
    </Tile>
  );
}

function MarginTile({ d }) {
  const m = d.margin;
  const below = m.pct != null && m.targetPct != null && m.pct < m.targetPct;
  return (
    <Tile label="Gross margin" value={m.pct == null ? "—" : `${m.pct}%`} to="/inventory">
      {m.targetPct != null && (
        <p className="flex items-center gap-1">
          {below
            ? <AlertTriangle size={12} style={{ color: "var(--viz-warning)" }} aria-hidden />
            : <CheckCircle2 size={12} style={{ color: "var(--viz-good)" }} aria-hidden />}
          {below ? "Below" : "At or above"} the {m.targetPct}% target
        </p>
      )}
      <p><span className="text-white tabular-nums">{kes(m.grossProfit)}</span> gross profit</p>
      {m.operatingProfit != null && (
        <p><span className="text-white tabular-nums">{kes(m.operatingProfit)}</span> after running costs</p>
      )}
    </Tile>
  );
}

function CollectedTile({ d }) {
  const c = d.collections;
  return (
    <Tile label="Collected" value={c.total ? kes(c.total) : "—"} to="/mpesa">
      {c.total ? (
        c.byType.slice(0, 3).map((t) => (
          <p key={t.type} className="flex justify-between gap-2">
            <span>{PAYMENT_LABEL[t.type] || t.type}</span>
            <span className="text-white tabular-nums">{kes(t.amount)}</span>
          </p>
        ))
      ) : (
        <p>No confirmed payments in this period</p>
      )}
      {c.mpesaMatchedPct != null && <p>{c.mpesaMatchedPct}% of M-Pesa matched to the till</p>}
      {d.cash && <p>Cash and bank now <span className="text-white tabular-nums">{kes(d.cash.balance)}</span></p>}
    </Tile>
  );
}

function OwedTile({ d }) {
  const r = d.receivables;
  return (
    <Tile label="Owed to the business" value={kes(r.total)} to="/debts">
      <p>{r.bills} open bill{r.bills === 1 ? "" : "s"}, as of now</p>
      {r.over30Pct != null && r.over30Pct > 0 && (
        <p className="flex items-center gap-1">
          <AlertTriangle size={12} style={{ color: r.over30Pct >= 50 ? "var(--viz-critical)" : "var(--viz-serious)" }} aria-hidden />
          <span className="text-white tabular-nums">{r.over30Pct}%</span> older than 30 days
        </p>
      )}
    </Tile>
  );
}

function LeakageTile({ d }) {
  const l = d.leakage;
  const level = l.voidPct == null ? null : l.voidPct >= 10 ? "critical" : l.voidPct >= 5 ? "serious" : l.voidPct >= 3 ? "warning" : null;
  return (
    <Tile label="Voided" value={l.voidPct == null ? "—" : `${l.voidPct}%`} to="/sales">
      <p className="flex items-center gap-1">
        {level
          ? <AlertTriangle size={12} style={{ color: SEVERITY[level].color }} aria-hidden />
          : <CheckCircle2 size={12} style={{ color: "var(--viz-good)" }} aria-hidden />}
        of sales · aim for under 3%
      </p>
      <p><span className="text-white tabular-nums">{kes(l.voidValue)}</span> on {l.voidCount} bill{l.voidCount === 1 ? "" : "s"}</p>
      {l.writtenOff > 0 && <p><span className="text-white tabular-nums">{kes(l.writtenOff)}</span> written off</p>}
    </Tile>
  );
}

function TrendChart({ d, onPick }) {
  // Skip months before trading started
  const first = d.trend.findIndex((t) => t.sales > 0);
  const data = (first < 0 ? [] : d.trend.slice(first)).map((t) => ({ ...t, label: monthName(t.month, "short") }));
  const target = d.sales.target;
  const best = data.reduce((a, t) => (t.sales > (a?.sales ?? -1) ? t : a), null);
  const avg = data.length ? data.reduce((s, t) => s + t.sales, 0) / data.length : 0;
  return (
    <Card
      className="lg:col-span-2"
      title="Sales by month"
      subtitle={data.length
        ? `Average ${kes(avg)} a month · best ${best.label} ${kes(best.sales)} · click a month to open it`
        : "No sales yet"}
    >
      <div className="h-48 sm:h-56">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, left: -8, bottom: 0 }} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke={GRID} strokeDasharray="0" strokeOpacity={0.6} />
            <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} />
            <YAxis tick={AXIS} axisLine={false} tickLine={false} tickFormatter={kesShort} width={44} />
            {target ? (
              <ReferenceLine y={target} stroke="var(--color-surface-400)" strokeDasharray="4 4"
                label={{ value: `Target ${kesShort(target)}`, position: "insideTopRight", fill: "var(--color-surface-400)", fontSize: 11 }} />
            ) : null}
            <Tooltip
              cursor={{ fill: "var(--color-surface-700)", opacity: 0.3 }}
              content={<ChartTip render={(t) => (
                <>
                  <p className="font-semibold text-white">{monthName(t.month)}</p>
                  <p className="text-surface-300 tabular-nums">{kes(t.sales)} · {t.bills} bills</p>
                  {t.grossMargin != null && <p className="text-surface-400">{t.grossMargin}% gross margin</p>}
                </>
              )} />}
            />
            <Bar dataKey="sales" radius={[4, 4, 0, 0]} onClick={(e) => onPick(e?.payload?.month || e?.month)} className="cursor-pointer">
              {data.map((t) => <Cell key={t.month} fill={t.month === d.month ? SERIES : MUTED} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}

function Rhythm({ d }) {
  const { days, bestDay, weekendShare, hours } = d.rhythm;
  // Order hours the way the business day runs: from 9am to 8:59am
  const ordered = [...hours].sort((a, b) => ((a.hour + 15) % 24) - ((b.hour + 15) % 24));
  const firstIdx = ordered.findIndex((h) => h.sales > 0);
  const lastIdx = ordered.length - 1 - [...ordered].reverse().findIndex((h) => h.sales > 0);
  const hourWindow = firstIdx < 0 ? [] : ordered.slice(firstIdx, lastIdx + 1).map((h) => ({ ...h, label: hourLabel(h.hour) }));
  const peak = hourWindow.reduce((a, h) => (h.sales > (a?.sales ?? -1) ? h : a), null);
  const tip = (label) => <ChartTip render={(x) => (
    <>
      <p className="font-semibold text-white">{label(x)}</p>
      <p className="text-surface-300 tabular-nums">{x.avg != null ? `${kes(x.avg)} on average` : `${x.share}% of sales`}</p>
    </>
  )} />;
  return (
    <Card title="When the money comes in" subtitle="Last 12 weeks">
      <p className="text-xs text-surface-400 mb-2">
        Fri–Sun bring <span className="text-white font-medium">{weekendShare ?? 0}%</span> of a week's sales.
        {" "}{bestDay.label}s average <span className="text-white font-medium">{kes(bestDay.avg)}</span>.
      </p>
      <div className="h-28">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={days} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="20%">
            <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} />
            <YAxis hide />
            <Tooltip cursor={{ fill: "var(--color-surface-700)", opacity: 0.3 }} content={tip((x) => x.label)} />
            <Bar dataKey="avg" fill={SERIES} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {peak && (
        <>
          <p className="text-xs text-surface-400 mt-3 mb-2">
            Busiest hour <span className="text-white font-medium">{hourLabel(peak.hour)}</span>, {peak.share}% of sales.
          </p>
          <div className="h-24">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={hourWindow} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="15%">
                <XAxis dataKey="label" tick={AXIS} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
                <YAxis hide />
                <Tooltip cursor={{ fill: "var(--color-surface-700)", opacity: 0.3 }} content={tip((x) => x.label)} />
                <Bar dataKey="share" fill={SERIES} radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </Card>
  );
}

function Receivables({ d }) {
  const r = d.receivables;
  const max = Math.max(1, ...r.buckets.map((b) => b.amount));
  return (
    <Card title="Who owes, and for how long" subtitle={`${kes(r.total)} on ${r.bills} open bills`}
      action={<MoreLink to="/debts">Pending bills</MoreLink>}>
      <div className="space-y-2">
        {r.buckets.map((b) => {
          const old = b.minDays > 30;
          return (
            <div key={b.label} className="grid grid-cols-[5.5rem_1fr_auto] sm:grid-cols-[6.5rem_1fr_auto] items-center gap-2 sm:gap-3 text-xs">
              <span className="flex items-center gap-1 text-surface-400">
                {old && <AlertTriangle size={11} style={{ color: b.minDays > 60 ? "var(--viz-critical)" : "var(--viz-serious)" }} aria-hidden />}
                {b.label}
              </span>
              <div className="h-2.5 rounded-sm bg-surface-700/50">
                <div className="h-full rounded-sm" style={{ width: `${(b.amount / max) * 100}%`, background: SERIES }} />
              </div>
              <span className="text-white tabular-nums text-right sm:w-28">
                {kes(b.amount)} <span className="text-surface-400">· {b.bills}</span>
              </span>
            </div>
          );
        })}
      </div>
      {r.holders.length > 0 && (
        <table className="w-full text-xs mt-4">
          <thead>
            <tr className="text-surface-400 text-left">
              <th className="font-normal py-1">Bills held by</th>
              <th className="font-normal py-1 text-right">Owed</th>
              <th className="font-normal py-1 text-right">Over 30d</th>
              <th className="font-normal py-1 text-right hidden sm:table-cell">Oldest</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-700/40">
            {r.holders.map((h) => (
              <tr key={h.name}>
                <td className="py-1.5 text-white">
                  {h.name}
                  {!h.active && <span className="ml-1.5 text-[10px] text-surface-400 border border-surface-600 rounded px-1">left</span>}
                </td>
                <td className="py-1.5 text-right text-white tabular-nums">{kes(h.owed)}</td>
                <td className="py-1.5 text-right text-surface-300 tabular-nums">{h.over30 ? kes(h.over30) : "—"}</td>
                <td className="py-1.5 text-right text-surface-300 tabular-nums hidden sm:table-cell">{h.oldestDays} days</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

function Products({ d }) {
  const { top, lowMargin } = d.products;
  return (
    <Card title="What makes the money" subtitle="Top products by gross profit this month"
      action={<MoreLink to="/products">Products</MoreLink>}>
      {top.length ? (
        <table className="w-full text-xs table-fixed sm:table-auto">
          <thead>
            <tr className="text-surface-400 text-left">
              <th className="font-normal py-1">Product</th>
              <th className="font-normal py-1 text-right hidden sm:table-cell">Sales</th>
              <th className="font-normal py-1 text-right">Profit</th>
              <th className="font-normal py-1 text-right">Margin</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-700/40">
            {top.map((p) => (
              <tr key={p.id}>
                <td className="py-1.5 pr-2 text-white truncate max-w-[9rem] sm:max-w-[14rem]">
                  <Link to={`/products/${p.id}`} className="hover:underline">{p.name}</Link>
                </td>
                <td className="py-1.5 text-right text-surface-300 tabular-nums hidden sm:table-cell">{kes(p.sales)}</td>
                <td className="py-1.5 text-right text-white tabular-nums">{p.noCost ? "—" : kes(p.profit)}</td>
                <td className="py-1.5 text-right text-surface-300 tabular-nums">{p.marginPct == null || p.noCost ? "no cost" : `${p.marginPct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-surface-400">No sales this month.</p>
      )}
      {lowMargin.length > 0 && (
        <div className="mt-4 pt-3 border-t border-surface-700/50">
          <p className="text-xs font-medium text-white flex items-center gap-1.5 mb-1.5">
            <AlertTriangle size={12} style={{ color: "var(--viz-warning)" }} aria-hidden />
            Selling well, earning little (under 25% margin)
          </p>
          {lowMargin.map((p) => (
            <p key={p.id} className="flex justify-between gap-2 text-xs text-surface-400 py-0.5">
              <Link to={`/products/${p.id}`} className="text-surface-300 hover:underline truncate">{p.name}</Link>
              <span className="tabular-nums shrink-0">{kes(p.sales)} at <span className="text-white">{p.marginPct}%</span></span>
            </p>
          ))}
        </div>
      )}
    </Card>
  );
}

function Stock({ d }) {
  let body;
  if (!d.stock?.tracked) {
    body = (
      <p className="text-xs text-surface-400">
        No product shows stock on hand, so stock-outs and shrinkage can't be seen yet.
        Record purchases and stock takes to see them here.
      </p>
    );
  } else if (!d.stockOuts.length) {
    body = (
      <p className="flex items-center gap-2 text-xs text-surface-400">
        <CheckCircle2 size={14} style={{ color: "var(--viz-good)" }} aria-hidden /> All the month's best sellers are in stock.
      </p>
    );
  } else {
    body = (
      <ul className="divide-y divide-surface-700/40">
        {d.stockOuts.slice(0, 8).map((s) => (
          <li key={s.id} className="flex justify-between gap-2 text-xs py-1.5">
            <span className="flex items-center gap-1.5 text-white truncate">
              <PackageX size={12} style={{ color: "var(--viz-serious)" }} aria-hidden /> {s.name}
            </span>
            <span className="text-surface-400 tabular-nums shrink-0">sells ~{kes(s.dailySales)}/day</span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Card title="Best sellers out of stock" subtitle="Top 30 sellers of the last 30 days"
      action={<MoreLink to="/inventory">Inventory</MoreLink>}>
      {body}
    </Card>
  );
}

// ── month picker ─────────────────────────────────────────────────────────────
// Arrows plus month/year selects: works the same in every browser and on phones
// (the native month input is a plain text box in some of them).
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FIRST_YEAR = 2024;
const shiftMonth = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

function MonthPicker({ value, max, onChange }) {
  const [y, m] = value.split("-").map(Number);
  const [maxY, maxM] = max.split("-").map(Number);
  const years = [];
  for (let yr = maxY; yr >= Math.min(FIRST_YEAR, y); yr -= 1) years.push(yr);
  const pick = (yr, mo) => {
    // Picking the current year with a later month lands on the latest allowed month
    const next = `${yr}-${String(mo).padStart(2, "0")}`;
    onChange(next > max ? max : next);
  };
  const btn = "p-2 rounded-lg bg-surface-900 border border-surface-700 text-surface-400 hover:text-white disabled:opacity-40 disabled:hover:text-surface-400";
  const sel = "bg-surface-900 border border-surface-700 rounded-lg pl-2 pr-1 py-1.5 text-sm text-white cursor-pointer";
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className={btn} onClick={() => onChange(shiftMonth(value, -1))} title="Previous month" aria-label="Previous month">
        <ChevronLeft size={14} />
      </button>
      <select className={sel} value={m} onChange={(e) => pick(y, Number(e.target.value))} aria-label="Month">
        {MONTHS_SHORT.map((label, i) => (
          <option key={label} value={i + 1} disabled={y === maxY && i + 1 > maxM}>{label}</option>
        ))}
      </select>
      <select className={sel} value={y} onChange={(e) => pick(Number(e.target.value), m)} aria-label="Year">
        {years.map((yr) => <option key={yr} value={yr}>{yr}</option>)}
      </select>
      <button type="button" className={btn} onClick={() => onChange(shiftMonth(value, 1))} disabled={value >= max}
        title="Next month" aria-label="Next month">
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────
const DashboardPage = () => {
  const [params, setParams] = useSearchParams();
  const thisMonth = currentMonth();
  const month = /^\d{4}-\d{2}$/.test(params.get("month") || "") ? params.get("month") : thisMonth;
  const setMonth = (m) => {
    if (!m || m > thisMonth) return;
    setParams(m === thisMonth ? {} : { month: m }, { replace: true });
  };

  const { data: d, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["reports", "executive", month],
    queryFn: () => fetchExecutive(month),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Business pulse</h1>
          <p className="text-sm text-surface-400">
            {d
              ? d.period.complete
                ? `${monthName(d.month)} · full month`
                : `${monthName(d.month)} · day ${d.period.daysElapsed} of ${d.period.daysInMonth}, to ${dayName(d.period.asOf)}`
              : monthName(month)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <MonthPicker value={month} max={thisMonth} onChange={setMonth} />
          <button
            onClick={() => refetch()}
            className="p-2 rounded-lg bg-surface-900 border border-surface-700 text-surface-400 hover:text-white"
            title="Refresh"
          >
            <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
          </button>
          <Link to="/settings" className="p-2 rounded-lg bg-surface-900 border border-surface-700 text-surface-400 hover:text-white" title="Targets">
            <Settings size={14} />
          </Link>
        </div>
      </div>

      {isLoading && <LoadingSpinner message="Reading the month..." />}
      {error && !d && (
        <Card>
          <p className="text-sm text-white">Couldn't load the dashboard.</p>
          <p className="text-xs text-surface-400 mt-1">{error.response?.data?.message || error.message}</p>
        </Card>
      )}

      {d && (
        <div className={`space-y-4 transition-opacity ${isFetching ? "opacity-70" : ""}`}>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <SalesTile d={d} />
            <MarginTile d={d} />
            <CollectedTile d={d} />
            <OwedTile d={d} />
            <LeakageTile d={d} />
          </div>

          <Attention items={d.attention} />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <TrendChart d={d} onPick={setMonth} />
            <Rhythm d={d} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Receivables d={d} />
            <Products d={d} />
          </div>

          <Stock d={d} />
        </div>
      )}
    </div>
  );
};

export default DashboardPage;
