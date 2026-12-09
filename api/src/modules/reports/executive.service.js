/**
 * Executive dashboard ("Business pulse"): where the business stands this month
 * and what needs attention, worked out on the server so every figure has one
 * definition.
 *
 *  - Sales: bills not voided, by business day; target from business_targets.
 *    The month-end projection adds, for every day left, the average sales of
 *    that weekday over the last 12 weeks (weekends carry the bar).
 *  - Gross margin: item sales less product cost price (current cost).
 *  - Collected: confirmed payments made in the period, on any bill.
 *  - Owed: open bills with a balance, now (not as at month end).
 *  - Leakage: voided bills with items, and write-offs, in the period.
 */
const repo = require("./executive.repository");
const mpesaRepo = require("../mpesa/mpesa.repository");

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const num = (v) => Number(v || 0);
const r0 = (v) => Math.round(num(v));
const r1 = (v) => Math.round(num(v) * 10) / 10;
const pct = (part, whole) => (num(whole) > 0 ? r1((num(part) / num(whole)) * 100) : null);

const iso = (d) => d.toISOString().slice(0, 10);
const parseDay = (s) => new Date(`${s}T00:00:00Z`);
const addDays = (s, n) => {
  const d = parseDay(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
const isoDow = (s) => ((parseDay(s).getUTCDay() + 6) % 7) + 1; // 1 = Monday
const fmtKes = (v) => `KSh ${Math.round(num(v)).toLocaleString("en-KE")}`;

/** The month's dates: start, end, and how far into it "as of" is. */
function periodOf(month, today) {
  const [y, m] = month.split("-").map(Number);
  const start = `${month}-01`;
  const end = iso(new Date(Date.UTC(y, m, 0)));
  if (start > today) {
    const err = new Error("This month has not started yet");
    err.status = 400;
    throw err;
  }
  const asOf = end < today ? end : today;
  const daysInMonth = daysBetween(start, end) + 1;
  const daysElapsed = daysBetween(start, asOf) + 1;
  // The same stretch of the month before (day 1 .. day N, capped at its end)
  const prevStart = iso(new Date(Date.UTC(y, m - 2, 1)));
  const prevEnd = iso(new Date(Date.UTC(y, m - 1, 0)));
  const prevAsOfCandidate = addDays(prevStart, daysElapsed - 1);
  const prevAsOf = prevAsOfCandidate < prevEnd ? prevAsOfCandidate : prevEnd;
  return {
    year: y, month: m, start, end, asOf, daysInMonth, daysElapsed,
    complete: asOf === end, prevStart, prevEnd, prevAsOf,
  };
}

/** Month-end sales: what's in, plus each remaining day at its weekday's average. */
function project(salesSoFar, period, dayAverages) {
  if (period.complete) return { projected: salesSoFar, method: "actual" };
  const byDow = new Map(dayAverages.map((d) => [num(d.dow), num(d.avg_sales)]));
  let rest = 0;
  // The current business day is still trading: count it at its average if it's behind.
  const todayAvg = byDow.get(isoDow(period.asOf)) || 0;
  for (let d = addDays(period.asOf, 1); d <= period.end; d = addDays(d, 1)) rest += byDow.get(isoDow(d)) || 0;
  return { projected: r0(salesSoFar + rest), remainingExpected: r0(rest), todayAverage: r0(todayAvg), method: "weekday" };
}

const DOW = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Rule-based findings, most serious and costly first. */
function findAttention(x) {
  const items = [];
  const add = (severity, title, detail, impact, link) => items.push({ severity, title, detail, impact: r0(impact), link });

  // 1. Sales against target (current month only)
  if (x.sales.target && !x.period.complete && x.period.daysElapsed >= 3) {
    const gap = x.sales.target - x.sales.projected;
    if (gap > x.sales.target * 0.05) {
      add(gap > x.sales.target * 0.15 ? "critical" : "serious",
        `On pace for ${fmtKes(x.sales.projected)}, ${fmtKes(gap)} short of target`,
        `${pct(x.sales.projected, x.sales.target)}% of the ${fmtKes(x.sales.target)} target. The weekend carries the month: ` +
        `${x.rhythm.bestDay.label}s average ${fmtKes(x.rhythm.bestDay.avg)}.`,
        gap, "/sales");
    }
  } else if (x.sales.target && x.period.complete && x.sales.amount < x.sales.target * 0.95) {
    add("serious", `Closed ${fmtKes(x.sales.target - x.sales.amount)} below target`,
      `${pct(x.sales.amount, x.sales.target)}% of the ${fmtKes(x.sales.target)} target.`, x.sales.target - x.sales.amount, "/sales");
  }

  // 2. Sales against the same days of last month
  if (x.sales.growth != null && x.sales.growth <= -10 && x.sales.prevAmount > 0) {
    add(x.sales.growth <= -20 ? "serious" : "warning",
      `Sales ${Math.abs(x.sales.growth)}% below the same days last month`,
      `${fmtKes(x.sales.amount)} against ${fmtKes(x.sales.prevAmount)} by day ${x.period.daysElapsed}.`,
      x.sales.prevAmount - x.sales.amount, "/sales");
  }

  // 3. Voids
  const voidPct = x.leakage.voidPct;
  if (voidPct != null && voidPct >= 5 && x.leakage.voidValue > 0) {
    const top = x.leakage.voiders[0];
    add(voidPct >= 10 ? "critical" : "serious",
      `${fmtKes(x.leakage.voidValue)} voided, ${voidPct}% of sales`,
      `${x.leakage.voidCount} bills with items were voided.` +
        (top ? ` Most by ${top.name} (${top.count} bills, ${fmtKes(top.value)}).` : "") +
        " A healthy bar keeps voids under 3%.",
      x.leakage.voidValue, "/sales");
  }

  // 4. Old debt
  const over30 = x.receivables.buckets.filter((b) => b.minDays > 30).reduce((s, b) => s + b.amount, 0);
  if (over30 > 0) {
    const holder = x.receivables.holders[0];
    add(over30 >= x.receivables.total * 0.5 ? "critical" : "serious",
      `${fmtKes(over30)} owed for more than 30 days`,
      `${pct(over30, x.receivables.total)}% of the ${fmtKes(x.receivables.total)} owed.` +
        (holder ? ` ${holder.name} holds ${fmtKes(holder.owed)} across ${holder.bills} bills.` : ""),
      over30, "/debts");
  }
  const departed = x.receivables.holders.filter((h) => h.active === false);
  if (departed.length) {
    const amt = departed.reduce((s, h) => s + h.owed, 0);
    add("serious", `${fmtKes(amt)} still on bills of staff who have left`,
      departed.map((h) => `${h.name} ${fmtKes(h.owed)}`).join(", ") + ". Collect or write off.", amt, "/debts");
  }

  // 5. Margin
  if (x.margin.pct != null && x.margin.targetPct != null && x.margin.pct < x.margin.targetPct - 1) {
    const lost = ((x.margin.targetPct - x.margin.pct) / 100) * x.margin.itemSales;
    add("warning", `Gross margin ${x.margin.pct}%, below the ${x.margin.targetPct}% target`,
      `Worth about ${fmtKes(lost)} this month. Check the low-margin sellers.`, lost, "/inventory");
  }
  const thin = x.products.lowMargin;
  if (thin.length) {
    add("warning", `${thin.length} strong seller${thin.length === 1 ? "" : "s"} below 25% margin`,
      thin.slice(0, 3).map((p) => `${p.name} ${p.marginPct}%`).join(", ") + ". Review price or cost.",
      thin.reduce((s, p) => s + p.sales * 0.1, 0), "/inventory");
  }

  // 6. Stock-outs of best sellers
  if (x.stock && !x.stock.tracked) {
    add("warning", "Stock levels are not being recorded",
      "No product shows stock on hand, so stock-outs and shrinkage cannot be seen. Record purchases and stock takes.",
      0, "/inventory");
  } else if (x.stockOuts.length) {
    const daily = x.stockOuts.reduce((s, p) => s + num(p.dailySales), 0);
    add(x.stockOuts.length >= 3 ? "serious" : "warning",
      `${x.stockOuts.length} best seller${x.stockOuts.length === 1 ? "" : "s"} out of stock`,
      `${x.stockOuts.slice(0, 4).map((p) => p.name).join(", ")}. They sell about ${fmtKes(daily)} a day.`,
      daily * 7, "/inventory");
  }

  // 7. M-Pesa not matched to bills
  if (x.mpesa && x.mpesa.unmatched > 0) {
    add(x.mpesa.unmatched >= 5000 ? "serious" : "warning",
      `${fmtKes(x.mpesa.unmatched)} on the KCB M-Pesa Till not matched`,
      `${x.mpesa.count} payment${x.mpesa.count === 1 ? "" : "s"} received but not matched to bills, tips or deposits.`,
      x.mpesa.unmatched, "/mpesa");
  }

  // 8. Product costs missing (margin is overstated)
  if (x.margin.linesWithoutCost > 0) {
    add("warning", `${x.margin.linesWithoutCost} items sold with no cost price`,
      "Gross margin counts them at zero cost, so it reads too high. Set their cost prices.", 0, "/inventory");
  }

  const rank = { critical: 0, serious: 1, warning: 2 };
  return items.sort((a, b) => rank[a.severity] - rank[b.severity] || b.impact - a.impact);
}

exports.getExecutive = async (query = {}) => {
  const today = await repo.getToday();
  const month = MONTH_RE.test(query.month || "") ? query.month : today.slice(0, 7);
  const period = periodOf(month, today);

  const [targetRow, sales, prevSales, prevFull, margin, collections, receivables, leakage, trend, rhythm, products, stockOuts, books, mpesa] =
    await Promise.all([
      repo.getTarget(period.year, period.month),
      repo.getSales(period.start, period.asOf),
      repo.getSales(period.prevStart, period.prevAsOf),
      repo.getSales(period.prevStart, period.prevEnd),
      repo.getMargin(period.start, period.asOf),
      repo.getCollections(period.start, period.asOf),
      repo.getReceivables(),
      repo.getLeakage(period.start, period.asOf),
      repo.getTrend(period.asOf),
      repo.getRhythm(period.asOf),
      repo.getProducts(period.start, period.asOf),
      repo.getStockOuts(period.asOf),
      repo.getBooks(period.start, period.asOf),
      mpesaRepo.getOpenItems().catch(() => null),
    ]);

  const target = targetRow ? num(targetRow.target_revenue) || null : null;
  const salesAmount = r0(sales.sales);
  const proj = project(salesAmount, period, rhythm.days);

  const itemSales = num(margin.sales);
  const grossProfit = itemSales - num(margin.cost);
  const marginPct = itemSales > 0 ? r1((grossProfit / itemSales) * 100) : null;

  const collectedTotal = collections.reduce((s, c) => s + num(c.amount), 0);
  const mpesaRow = collections.find((c) => c.payment_type === "mpesa");

  const bucketDefs = [
    { key: "0_7", label: "0–7 days", minDays: 0 },
    { key: "8_30", label: "8–30 days", minDays: 8 },
    { key: "31_60", label: "31–60 days", minDays: 31 },
    { key: "60", label: "Over 60 days", minDays: 61 },
  ];
  const buckets = bucketDefs.map((b) => ({
    label: b.label,
    minDays: b.minDays,
    amount: r0(receivables[`d${b.key}`]),
    bills: num(receivables[`n${b.key}`]),
  }));

  const dayAvgs = rhythm.days.map((d) => ({ dow: num(d.dow), label: DOW[num(d.dow)], avg: r0(d.avg_sales) }));
  const bestDay = dayAvgs.reduce((a, b) => (b.avg > (a?.avg ?? -1) ? b : a), null) || { label: "—", avg: 0 };
  const hourTotal = rhythm.hours.reduce((s, h) => s + num(h.sales), 0);
  const hours = rhythm.hours.map((h) => ({ hour: num(h.hour), sales: r0(h.sales), share: pct(h.sales, hourTotal) }));
  const weekendShare = pct(
    dayAvgs.filter((d) => d.dow >= 5).reduce((s, d) => s + d.avg, 0),
    dayAvgs.reduce((s, d) => s + d.avg, 0),
  );

  const productRows = products.map((p) => ({
    id: p.id,
    name: p.name,
    quantity: num(p.quantity),
    sales: r0(p.sales),
    profit: r0(p.profit),
    marginPct: pct(p.profit, p.sales),
    noCost: p.no_cost,
  }));
  const productSales = productRows.reduce((s, p) => s + p.sales, 0);
  const lowMargin = productRows
    .filter((p) => !p.noCost && p.marginPct != null && p.marginPct < 25 && p.sales >= productSales * 0.01)
    .sort((a, b) => b.sales - a.sales)
    .slice(0, 5);

  const voidValue = r0(leakage.voids.value);
  const result = {
    month: `${period.year}-${String(period.month).padStart(2, "0")}`,
    period: {
      start: period.start, end: period.end, asOf: period.asOf, today,
      daysElapsed: period.daysElapsed, daysInMonth: period.daysInMonth, complete: period.complete,
    },
    sales: {
      amount: salesAmount,
      bills: num(sales.bills),
      avgBill: num(sales.bills) ? r0(salesAmount / num(sales.bills)) : 0,
      prevAmount: r0(prevSales.sales),
      prevMonthTotal: r0(prevFull.sales),
      growth: num(prevSales.sales) > 0 ? r1(((salesAmount - num(prevSales.sales)) / num(prevSales.sales)) * 100) : null,
      target,
      targetAuto: !!targetRow?.auto_generated,
      ...proj,
      projectedPctOfTarget: target ? pct(proj.projected, target) : null,
    },
    margin: {
      itemSales: r0(itemSales),
      grossProfit: r0(grossProfit),
      pct: marginPct,
      targetPct: targetRow?.target_gross_margin != null ? num(targetRow.target_gross_margin) : null,
      linesWithoutCost: num(margin.lines_without_cost),
      opex: num(books.opex.lines) ? r0(books.opex.amount) : null,
      operatingProfit: num(books.opex.lines) ? r0(grossProfit - num(books.opex.amount)) : null,
    },
    collections: {
      total: r0(collectedTotal),
      byType: collections.map((c) => ({ type: c.payment_type, amount: r0(c.amount), count: num(c.count) })),
      mpesaMatchedPct: mpesaRow ? pct(mpesaRow.matched, mpesaRow.amount) : null,
    },
    receivables: {
      total: r0(receivables.total),
      bills: num(receivables.bills),
      buckets,
      over30Pct: pct(buckets.filter((b) => b.minDays > 30).reduce((s, b) => s + b.amount, 0), receivables.total),
      holders: receivables.holders.map((h) => ({
        name: h.name, active: h.active, bills: num(h.bills), owed: r0(h.owed), over30: r0(h.over30), oldestDays: num(h.oldest_days),
      })),
    },
    leakage: {
      voidValue,
      voidCount: num(leakage.voids.count),
      voidPct: pct(voidValue, salesAmount + voidValue),
      voiders: leakage.voiders.map((v) => ({ name: v.name, count: num(v.count), value: r0(v.value) })),
      writtenOff: r0(leakage.writeOffs.value),
      writeOffCount: num(leakage.writeOffs.count),
    },
    cash: num(books.cash.lines) ? { balance: r0(books.cash.balance) } : null,
    trend: trend.map((t) => ({
      month: t.month, sales: r0(t.sales), bills: num(t.bills),
      grossMargin: t.gross_margin == null ? null : num(t.gross_margin),
    })),
    rhythm: { days: dayAvgs, bestDay, weekendShare, hours },
    products: { top: productRows.slice(0, 8), lowMargin },
    stock: { tracked: stockOuts.tracked },
    stockOuts: stockOuts.rows.map((s) => ({ id: s.id, name: s.name, dailySales: r0(s.daily_sales) })),
    mpesa: mpesa ? { unmatched: r0(mpesa.unmatched_amount), count: num(mpesa.unmatched_count) } : null,
  };
  result.attention = findAttention({ ...result, products: { lowMargin } });
  return result;
};

exports._internal = { periodOf, project, findAttention };
