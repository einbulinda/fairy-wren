jest.mock("../executive.repository", () => ({}));
jest.mock("../../mpesa/mpesa.repository", () => ({}));

const { periodOf, project, findAttention } = require("../executive.service")._internal;

describe("periodOf", () => {
  it("runs a current month up to today and compares with the same days of last month", () => {
    const p = periodOf("2026-12", "2026-12-09");
    expect(p).toMatchObject({
      start: "2026-12-01", end: "2026-12-31", asOf: "2026-12-09",
      daysElapsed: 9, daysInMonth: 31, complete: false,
      prevStart: "2026-11-01", prevAsOf: "2026-11-09", prevEnd: "2026-11-30",
    });
  });

  it("treats a past month as complete", () => {
    const p = periodOf("2026-11", "2026-12-09");
    expect(p).toMatchObject({ asOf: "2026-11-30", daysElapsed: 30, complete: true, prevAsOf: "2026-10-30" });
  });

  it("caps the comparison at the end of a shorter previous month", () => {
    const p = periodOf("2026-03", "2026-03-31");
    expect(p.prevStart).toBe("2026-02-01");
    expect(p.prevAsOf).toBe("2026-02-28");
  });

  it("rolls back across the year", () => {
    expect(periodOf("2026-01", "2026-01-05").prevStart).toBe("2025-12-01");
  });

  it("rejects a month that has not started", () => {
    expect(() => periodOf("2027-01", "2026-12-09")).toThrow(expect.objectContaining({ status: 400 }));
  });
});

describe("project", () => {
  const days = [1, 2, 3, 4, 5, 6, 7].map((dow) => ({ dow, avg_sales: dow === 6 ? 50000 : 1000 }));

  it("returns the actual figure for a complete month", () => {
    expect(project(500, periodOf("2026-11", "2026-12-09"), days)).toEqual({ projected: 500, method: "actual" });
  });

  it("adds each remaining day at its weekday average", () => {
    // 2026-12-27 (Sun) as of: 28 Mon .. 31 Thu remain, 1,000 each
    const r = project(100000, periodOf("2026-12", "2026-12-27"), days);
    expect(r).toMatchObject({ projected: 104000, remainingExpected: 4000, method: "weekday" });
  });

  it("weights the remaining Saturdays", () => {
    // 2026-12-24 (Thu) as of: Fri 25, Sat 26, Sun 27, Mon 28 .. Thu 31
    const r = project(0, periodOf("2026-12", "2026-12-24"), days);
    expect(r.remainingExpected).toBe(50000 + 6 * 1000);
  });
});

describe("findAttention", () => {
  const base = () => ({
    period: periodOf("2026-11", "2026-12-09"),
    sales: { amount: 1000000, target: 1000000, projected: 1000000, growth: 2, prevAmount: 980000 },
    margin: { pct: 36, targetPct: 35, itemSales: 1000000, linesWithoutCost: 0 },
    receivables: { total: 0, buckets: [], holders: [] },
    leakage: { voidPct: 1, voidValue: 10000, voidCount: 2, voiders: [] },
    rhythm: { bestDay: { label: "Sat", avg: 50000 } },
    products: { lowMargin: [] },
    stock: { tracked: true },
    stockOuts: [],
    mpesa: null,
  });

  it("is empty for a healthy month", () => {
    expect(findAttention(base())).toEqual([]);
  });

  it("flags a month that closed below target", () => {
    const x = base();
    x.sales.amount = 600000;
    const [a] = findAttention(x);
    expect(a).toMatchObject({ severity: "serious", impact: 400000, title: "Closed KSh 400,000 below target" });
  });

  it("flags the pace of a current month short of target", () => {
    const x = base();
    x.period = periodOf("2026-12", "2026-12-09");
    x.sales.projected = 700000;
    const [a] = findAttention(x);
    expect(a.severity).toBe("critical");
    expect(a.impact).toBe(300000);
  });

  it("ranks by severity, then by money at stake", () => {
    const x = base();
    x.leakage = { voidPct: 12, voidValue: 120000, voidCount: 30, voiders: [{ name: "A", count: 30, value: 120000 }] };
    x.receivables = {
      total: 100000,
      buckets: [{ minDays: 0, amount: 40000 }, { minDays: 31, amount: 60000 }],
      holders: [{ name: "B", owed: 20000, bills: 3, active: false }],
    };
    x.stockOuts = [{ name: "Tusker", dailySales: 1000 }];
    const out = findAttention(x);
    expect(out.map((a) => a.severity)).toEqual(["critical", "critical", "serious", "warning"]);
    expect(out[0].impact).toBe(120000);
    expect(out[3]).toMatchObject({ title: "1 best seller out of stock", impact: 7000 });
  });

  it("says so when stock is not recorded instead of listing stock-outs", () => {
    const x = base();
    x.stock = { tracked: false };
    const out = findAttention(x);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("Stock levels are not being recorded");
  });
});
