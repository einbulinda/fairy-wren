/**
 * Staff debts, bad debts and collection reports (collection checkpoint,
 * stage 6). Owners only.
 *
 *  - Debts: every bill still owed, by the staff member who owns it, by due
 *    state (not yet due / overdue / lapsed) and by age. Bills of staff who
 *    have left (inactive) come first: they can't be collected through the
 *    checkpoint or payroll.
 *  - Write-off: an Owner marks a bill as bad debt when it can't be collected
 *    (Dr 7209 Bad Debts / Cr 1201 A/R Open Bills, see migration 20261204_001).
 *  - Reports: promises kept vs missed per staff member, and each day's
 *    checkpoints.
 */
const repo = require("./collections.repository");
const collections = require("./collections.service");
const billsRepo = require("../bills/bills.repository");
const auditRepo = require("../audit/audit.repository");
const ownerMail = require("../../utils/ownerMail");
const { formatKsh } = require("../../utils/money");

const { billState, policyOf, addDays, daysBetween } = collections._internal;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

/** Errors raised by write_off_bad_debt(). */
const SQL_ERROR_CODES = new Set([
  "BILL_NOT_FOUND",
  "BAD_DEBT_NOT_OPEN",
  "BAD_DEBT_PENDING_PAYMENTS",
  "BAD_DEBT_NOTHING_OWED",
  "BAD_DEBT_RECOVERED",
]);

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const fail = (code, detail) => {
  const err = new Error(code);
  if (detail) err.details = [detail];
  return err;
};
const isOwner = (context) => context?.role === "owner";

/** Age buckets on days since the bill's business day. */
const AGE_BUCKETS = [
  { key: "d0_5", max: 5 },
  { key: "d6_10", max: 10 },
  { key: "d11_30", max: 30 },
  { key: "d31_90", max: 90 },
  { key: "d90plus", max: Infinity },
];
const ageBucket = (days) => AGE_BUCKETS.find((b) => days <= b.max).key;
const emptyBuckets = () => ({
  state: { ok: 0, overdue: 0, lapsed: 0 },
  age: Object.fromEntries(AGE_BUCKETS.map((b) => [b.key, 0])),
});

/** A from/to range ('YYYY-MM-DD'), defaulting to the last `days` days. */
function rangeOf(query, today, days = 30) {
  const to = DATE_RE.test(query.to || "") ? query.to : today;
  // days "month": from the 1st of the end date's month
  const fallback = days === "month" ? `${to.slice(0, 8)}01` : addDays(to, -(days - 1));
  const from = DATE_RE.test(query.from || "") ? query.from : fallback;
  if (daysBetween(from, to) < 0) throw fail("COLLECTION_INVALID_RANGE", "The start date is after the end date");
  if (daysBetween(from, to) > MAX_RANGE_DAYS) throw fail("COLLECTION_INVALID_RANGE", "Choose at most a year");
  return { from, to };
}

/* ======================================================
   DEBTS BY STAFF MEMBER
   ====================================================== */

/**
 * GET /collections/debts (Owners)
 * → { today, totals, departed, staff: [{ user, owed, bills, buckets }] }
 */
exports.getDebts = async (context) => {
  if (!isOwner(context)) throw fail("FORBIDDEN");
  const clock = await repo.getClock();
  const today = clock.business_date;
  const policy = policyOf(clock.settings || {});
  const rows = await repo.listOwedBills();

  const byUser = new Map();
  const totals = { owed: 0, bills: 0, ...emptyBuckets() };
  const departed = { owed: 0, bills: 0, staff: 0 };

  for (const b of rows) {
    const s = billState(b, today, policy);
    const age = Math.max(0, daysBetween(b.business_date, today));
    const owed = r2(b.balance_due);
    const key = b.owner_id || "none";
    if (!byUser.has(key)) {
      byUser.set(key, {
        user: b.owner_id
          ? {
              id: b.owner_id,
              name: b.owner_name,
              role: b.owner_role,
              active: b.owner_active,
              departed: !b.owner_active,
              revoked: b.owner_revoked,
              creditLimit: b.credit_limit == null ? null : r2(b.credit_limit),
            }
          : null,
        owed: 0,
        buckets: emptyBuckets(),
        bills: [],
      });
    }
    const g = byUser.get(key);
    g.owed = r2(g.owed + owed);
    g.buckets.state[s.state] = r2(g.buckets.state[s.state] + owed);
    g.buckets.age[ageBucket(age)] = r2(g.buckets.age[ageBucket(age)] + owed);
    g.bills.push({
      id: b.id,
      invoiceNumber: b.invoice_number,
      customerName: b.customer_name,
      status: b.status,
      opened: b.business_date,
      ageDays: age,
      total: r2(b.total),
      paid: r2(b.amount_paid),
      pending: r2(b.pending_amount),
      owed,
      dueDate: s.due,
      extended: s.extended,
      dueState: s.state,
      recoveryStatus: b.recovery_status,
      // Management is collecting it (ERP → Collections)
      management: b.management
        ? { responsibleName: b.management.responsible_name, dueDate: b.management.due_date }
        : null,
    });

    totals.owed = r2(totals.owed + owed);
    totals.bills += 1;
    totals.state[s.state] = r2(totals.state[s.state] + owed);
    totals.age[ageBucket(age)] = r2(totals.age[ageBucket(age)] + owed);
    if (b.owner_id && !b.owner_active) {
      departed.owed = r2(departed.owed + owed);
      departed.bills += 1;
    }
  }

  const staff = [...byUser.values()].sort(
    (a, b) => Number(!!b.user?.departed) - Number(!!a.user?.departed) || b.owed - a.owed,
  );
  for (const g of staff) g.bills.sort((a, b) => b.ageDays - a.ageDays);
  departed.staff = staff.filter((g) => g.user?.departed).length;
  return { today, totals, departed, staff };
};

/** GET /collections/debts/departed → { owed, bills, staff } (ERP dashboard card) */
exports.getDepartedSummary = async (context) => {
  const { departed } = await exports.getDebts(context);
  return departed;
};

/* ======================================================
   WRITE-OFF
   ====================================================== */

/**
 * POST /collections/bills/:id/write-off { reason } (Owners)
 * Writes off what the bill still owes as a bad debt.
 */
exports.writeOff = async (billId, body = {}, context) => {
  if (!isOwner(context)) throw fail("FORBIDDEN");
  if (!UUID_RE.test(billId || "")) throw fail("BILL_NOT_FOUND");
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (reason.length < 3) throw fail("BAD_DEBT_REASON_REQUIRED");

  let result;
  try {
    result = await repo.writeOffBill({ billId, by: context.userId, reason });
  } catch (err) {
    if (SQL_ERROR_CODES.has(err.message)) throw fail(err.message, err.detail);
    // The chart of accounts lacks 7209 Bad Debts or 1201 A/R Open Bills.
    if (/^Missing GL account/.test(err.message || "")) throw fail("BAD_DEBT_ACCOUNTS_MISSING", err.message);
    throw err;
  }

  await auditRepo
    .log({
      entity: "bills",
      entity_id: billId,
      action: "BILL_WRITTEN_OFF",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: {
        invoice_number: result.invoice_number,
        amount: result.amount,
        owner_id: result.owner_id,
        reason,
        journal_entry_id: result.journal_entry_id,
        recoveries_cancelled: result.recoveries_cancelled,
      },
    })
    .catch(() => {});

  // The other Owners hear about it (one Owner acts alone).
  const names = await billsRepo.getProfileNames([result.owner_id, context.userId].filter(Boolean)).catch(() => ({}));
  ownerMail
    .sendToOwners({
      subject: `Bad debt written off: ${result.invoice_number} (${formatKsh(result.amount)})`,
      heading: "A bill was written off as bad debt",
      lines: [
        `${result.invoice_number}${result.customer_name ? ` (${result.customer_name})` : ""}: ${formatKsh(result.amount)}.`,
        names[result.owner_id] ? `Bill owned by ${names[result.owner_id]}.` : "",
        `Written off by ${names[context.userId] || "an Owner"}: "${reason}".`,
        "Posted to 7209 Bad Debts.",
      ].filter(Boolean),
      actionUrl: ownerMail.erpUrl("/debts?tab=write-offs"),
      actionLabel: "View in ERP",
    })
    .catch(() => {});

  return {
    id: result.id,
    billId,
    invoiceNumber: result.invoice_number,
    amount: r2(result.amount),
    journalEntryId: result.journal_entry_id,
    recoveriesCancelled: result.recoveries_cancelled,
  };
};

/** GET /collections/write-offs?from&to (Owners; default last 90 days) */
exports.listWriteOffs = async (query = {}, context) => {
  if (!isOwner(context)) throw fail("FORBIDDEN");
  const { business_date: today } = await repo.getClock();
  const { from, to } = rangeOf(query, today, 90);
  const rows = await repo.listWriteOffs({ from, to, limit: 1000 });
  const items = rows.map((w) => ({
    id: w.id,
    amount: r2(w.amount),
    reason: w.reason,
    createdAt: w.created_at,
    businessDate: w.business_date,
    journalEntryId: w.journal_entry_id,
    bill: { id: w.bill_id, invoiceNumber: w.invoice_number, customerName: w.customer_name, opened: w.opened },
    owner: w.owner,
    writtenOffBy: w.written_off_by,
  }));
  return { from, to, total: r2(items.reduce((t, w) => t + w.amount, 0)), items };
};

/* ======================================================
   REPORTS
   ====================================================== */

/**
 * Outcome of a promise: kept (bill settled by the promised date), missed
 * (date passed, or settled late, or written off), or due (date not reached,
 * still owed).
 */
function promiseOutcome(p, today) {
  const settled = p.bill_status === "completed" || (p.bill_status !== "written_off" && Number(p.balance_due) < 1);
  if (settled && (!p.last_paid_on || p.last_paid_on <= p.promised_date)) return "kept";
  if (!settled && p.bill_status !== "written_off" && p.promised_date >= today) return "due";
  return "missed";
}

/**
 * GET /collections/reports/promises?from&to (Owners; default last 30 days)
 * Promises falling due in the range → per staff member kept / missed / due.
 */
exports.getPromiseReport = async (query = {}, context) => {
  if (!isOwner(context)) throw fail("FORBIDDEN");
  const { business_date: today } = await repo.getClock();
  const { from, to } = rangeOf(query, today, 30);
  const rows = await repo.listPromises({ from, to });

  const byUser = new Map();
  const blank = () => ({ kept: 0, missed: 0, due: 0, keptAmount: 0, missedAmount: 0, dueAmount: 0 });
  const totals = blank();
  for (const p of rows) {
    const outcome = promiseOutcome(p, today);
    if (!byUser.has(p.owner_id)) {
      byUser.set(p.owner_id, {
        user: { id: p.owner_id, name: p.owner_name, role: p.owner_role, active: p.owner_active },
        ...blank(),
        promises: [],
      });
    }
    const g = byUser.get(p.owner_id);
    const amount = r2(p.outstanding);
    for (const t of [g, totals]) {
      t[outcome] += 1;
      t[`${outcome}Amount`] = r2(t[`${outcome}Amount`] + amount);
    }
    g.promises.push({
      billId: p.bill_id,
      invoiceNumber: p.invoice_number,
      customerName: p.customer_name,
      kind: p.kind,
      promisedOn: p.promised_on,
      promisedDate: p.promised_date,
      amount,
      billStatus: p.bill_status,
      lastPaidOn: p.last_paid_on,
      outcome,
    });
  }
  const rate = (t) => (t.kept + t.missed > 0 ? Math.round((t.kept / (t.kept + t.missed)) * 100) : null);
  const staff = [...byUser.values()]
    .map((g) => ({ ...g, keptRate: rate(g) }))
    .sort((a, b) => b.missed - a.missed || (a.user.name || "").localeCompare(b.user.name || ""));
  return { from, to, today, totals: { ...totals, keptRate: rate(totals) }, staff };
};

/** GET /collections/reports/checkpoints?from&to (Owners; default last 14 days) */
exports.getCheckpointLog = async (query = {}, context) => {
  if (!isOwner(context)) throw fail("FORBIDDEN");
  const { business_date: today } = await repo.getClock();
  const { from, to } = rangeOf(query, today, "month"); // the current month by default
  const rows = await repo.listCheckpointLog({ from, to, limit: 2000 });
  return {
    from,
    to,
    items: rows.map((c) => ({
      id: c.id,
      businessDate: c.business_date,
      status: c.status,
      user: c.user,
      totalOutstanding: r2(c.total_outstanding),
      creditLimit: c.credit_limit == null ? null : r2(c.credit_limit),
      overLimit: c.over_limit,
      hasExtension: c.has_extension,
      hasLapsed: c.has_lapsed,
      mode: c.mode,
      submittedAt: c.submitted_at,
      decidedAt: c.decided_at,
      decidedBy: c.decided_by,
      decisionNote: c.decision_note,
      plans: c.plans,
      extensions: c.extensions,
      lapsed: c.lapsed,
    })),
  };
};

exports._internal = { promiseOutcome, ageBucket, rangeOf };
