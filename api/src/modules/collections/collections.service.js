/**
 * Daily collection checkpoint (see migration 20261202_003).
 *
 * At their first POS login of a business day (after business_day_start), every
 * user except Owners reviews the previous night's bills and gives each open
 * bill they own a plan: a reason and a settlement date, unless they clear it
 * (M-Pesa prompt or any payment). Plans within the user's credit limit are
 * approved automatically; over the limit, an extension or a lapsed bill
 * waits for an Owner (ERP → Approvals, stage 4).
 *
 * Bill due date: its business date (or the cut-off date, if later) +
 * collection_max_days; or the Owner-approved extension date (once per bill,
 * at most collection_extension_max_days later).
 *   ok      due today or later      → plan, date between today and due
 *   overdue past due, not extended  → extension request (Owner)
 *   lapsed  past an extension       → Owner decides (stage 5 revokes the limit)
 *
 * Mode (settings.collection_checkpoint_mode): off | record | enforce.
 * In "record" the checkpoint is a trial: shown and submitted but never
 * blocking, and plans may be saved for some bills only ("partial"). With
 * settings.collection_trial_end_date set, "record" acts as "enforce" from the
 * day after that date.
 *
 * A bill with an ownership transfer waiting (bill_owner_transfers) is
 * accounted for: it needs no plan while the new owner or an Owner decides.
 *
 * A bill management has taken over (ERP → Collections, migration
 * 20261210_002) is left out altogether: no plan, not counted against the
 * limit, never lapses against the user.
 */
const repo = require("./collections.repository");
const managementRepo = require("./collections.management.repository");
const auditRepo = require("../audit/audit.repository");
const ownerMail = require("../../utils/ownerMail");
const { formatKsh } = require("../../utils/money");

const MODES = ["off", "record", "enforce"];
const OWED_MIN = 1; // bills owing less than KSh 1 need no plan
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const fail = (code, detail) => {
  const err = new Error(code);
  if (detail) err.details = [detail];
  return err;
};

/* ── calendar helpers on 'YYYY-MM-DD' strings (no time zones involved) ── */
const toUTC = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const addDays = (d, n) => new Date(toUTC(d) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86400000);

/**
 * Policy from settings, with safe defaults. `today` (business date) decides
 * whether the trial is over: then "record" is enforced.
 */
function policyOf(settings = {}, today = null) {
  const int = (v, d) => (Number.isInteger(Number(v)) ? Number(v) : d);
  const configured = MODES.includes(settings.collection_checkpoint_mode) ? settings.collection_checkpoint_mode : "record";
  const trialEnd = DATE_RE.test(settings.collection_trial_end_date || "") ? settings.collection_trial_end_date : null;
  const trialOver = configured === "record" && !!trialEnd && !!today && today > trialEnd;
  return {
    mode: trialOver ? "enforce" : configured,
    configuredMode: configured,
    trialEnd,
    cutoffDate: DATE_RE.test(settings.collection_cutoff_date || "") ? settings.collection_cutoff_date : null,
    maxDays: int(settings.collection_max_days, 5),
    extensionDays: int(settings.collection_extension_max_days, 5),
    dayStart: settings.business_day_start || "09:00",
    dayEnd: settings.business_day_end || "05:00",
  };
}

/** 05:00 ≤ now < 09:00 is the tail of last night: no checkpoint yet. */
const inQuietHours = (nowTime, policy) => nowTime >= policy.dayEnd && nowTime < policy.dayStart;

/** What a bill needs today. */
function billState(bill, today, policy) {
  const due = bill.extended_until || bill.base_due;
  const extended = !!bill.extended_until;
  const daysLeft = daysBetween(today, due);
  // Past due: "overdue" until the extension window closes (an extension can
  // still be asked for); "lapsed" after an extension's date or once the window
  // has passed without one (stage 5 acts on lapses).
  let state = "ok";
  if (daysLeft < 0) {
    const windowClosed = daysBetween(today, addDays(due, policy.extensionDays)) < 0;
    state = extended || policy.extensionDays <= 0 || windowClosed ? "lapsed" : "overdue";
  }
  const latestAllowed =
    state === "ok" ? due : state === "overdue" ? addDays(due, policy.extensionDays) : addDays(today, policy.maxDays);
  return { due, extended, daysLeft, state, latestAllowed };
}

function billDto(b, today, policy) {
  const s = billState(b, today, policy);
  return {
    id: b.id,
    invoiceNumber: b.invoice_number,
    customerName: b.customer_name,
    status: b.status,
    createdAt: b.created_at,
    businessDate: b.business_date,
    total: r2(b.total),
    paid: r2(b.amount_paid),
    pending: r2(b.pending_amount),
    balance: r2(b.balance_due),
    outstanding: r2(b.payable_amount),
    dueDate: s.due,
    extended: s.extended,
    daysLeft: s.daysLeft,
    dueState: s.state,
    latestAllowedDate: s.latestAllowed,
    lastPrompt: b.last_prompt,
    lastPlan: b.last_plan,
    pendingTransfer: b.pending_transfer
      ? {
          id: b.pending_transfer.id,
          toUser: b.pending_transfer.to_user,
          requestedBy: b.pending_transfer.requested_by,
          note: b.pending_transfer.note,
          createdAt: b.pending_transfer.created_at,
        }
      : null,
    transferCount: Number(b.transfer_count || 0),
  };
}

/**
 * The trial as the POS shows it: its last day and what changes after it.
 * null when the checkpoint was never a trial ("enforce" or "off" set by hand).
 */
function trialOf(policy, today) {
  if (policy.configuredMode !== "record") return null;
  return {
    active: policy.mode === "record",
    endDate: policy.trialEnd,
    daysLeft: policy.trialEnd ? daysBetween(today, policy.trialEnd) : null,
  };
}

function checkpointDto(c) {
  if (!c) return null;
  return {
    id: c.id,
    businessDate: c.business_date,
    status: c.status,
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
    plans: (c.plans || []).map((p) => ({
      id: p.id,
      billId: p.bill_id,
      invoiceNumber: p.invoice_number,
      customerName: p.customer_name,
      kind: p.kind,
      reason: p.reason,
      promisedDate: p.promised_date,
      dueDate: p.due_date,
      outstanding: r2(p.outstanding),
      status: p.status,
      decisionNote: p.decision_note,
    })),
  };
}

const DONE = ["cleared", "auto_approved", "approved"];

/**
 * Where the user stands today:
 *   exempt | off | quiet (05:00–09:00) | due (submit plans) | partial (trial:
 *   some plans saved) | waiting (Owner) | rejected (resubmit) | revoked
 *   (limit revoked) | done
 * `blocking` is true only in enforce mode (or once the trial is over).
 */
exports.getStatus = async (context) => {
  const [clock, user] = await Promise.all([repo.getClock(), repo.getUser(context.userId)]);
  if (!user) throw fail("USER_NOT_FOUND");
  const today = clock.business_date;
  const policy = policyOf(clock.settings || {}, today);
  const base = {
    mode: policy.mode,
    trial: trialOf(policy, today),
    businessDate: today,
    previousDate: clock.previous_date,
    nowTime: clock.now_time,
    window: { start: policy.dayStart, end: policy.dayEnd },
    policy: { cutoffDate: policy.cutoffDate, maxDays: policy.maxDays, extensionDays: policy.extensionDays },
  };

  if (user.role === "owner") return { ...base, state: "exempt", required: false, blocking: false };
  if (policy.mode === "off") return { ...base, state: "off", required: false, blocking: false };

  // Enforce: apply lapses for this user now, so a revocation shows at once.
  if (policy.mode === "enforce") {
    const changes = await repo.enforceLapses(user.id);
    if (changes.length) {
      notifyOwnersOfLapses(changes).catch(() => {});
      Object.assign(user, await repo.getUser(user.id));
    }
  }

  const [checkpointRow, ownedRows, previousRows, managed] = await Promise.all([
    repo.getCheckpoint(user.id, today),
    repo.listOwnedOpenBills(user.id),
    repo.listBusinessDayBills(clock.previous_date),
    // Shown as a note only: never let it stop the checkpoint.
    managementRepo.countManagedForOwner(user.id).catch(() => null),
  ]);

  const myBills = ownedRows.map((b) => billDto(b, today, policy));
  const owed = myBills.filter((b) => b.outstanding >= OWED_MIN);
  const outstanding = r2(owed.reduce((s, b) => s + b.outstanding, 0));
  const limit = r2(user.credit_limit);
  const revoked = !!user.credit_limit_revoked_at;

  // A checkpoint waiting only because the user was over their limit is
  // approved as soon as payments bring them back within it.
  let checkpoint = checkpointRow;
  if (
    checkpoint?.status === "pending" &&
    !checkpoint.has_extension &&
    !checkpoint.has_lapsed &&
    !revoked &&
    outstanding <= limit
  ) {
    if (await repo.autoApprovePending(checkpoint.id)) checkpoint = await repo.getCheckpoint(user.id, today);
  }

  let state;
  if (revoked) state = "revoked";
  else if (checkpoint && DONE.includes(checkpoint.status)) state = "done";
  else if (checkpoint?.status === "pending") state = "waiting";
  else if (checkpoint?.status === "rejected") state = "rejected";
  else if (inQuietHours(clock.now_time, policy)) state = "quiet";
  else if (checkpoint?.status === "partial") state = "partial";
  else state = "due";

  // Nothing to account for (no bill owed, or only ones being transferred):
  // record the day as cleared, as an empty submit would, and let them in.
  if (["due", "partial", "rejected"].includes(state) && !owed.some((b) => !b.pendingTransfer)) {
    const id = await repo.saveCheckpoint(
      {
        userId: user.id,
        businessDate: today,
        status: "cleared",
        totalOutstanding: outstanding,
        creditLimit: limit,
        overLimit: outstanding > limit,
        hasExtension: false,
        hasLapsed: false,
        mode: policy.mode,
      },
      [],
    );
    checkpoint = await repo.getCheckpoint(user.id, today);
    if (checkpoint && DONE.includes(checkpoint.status)) state = "done";
    if (id) {
      auditRepo
        .log({
          entity: "collection_checkpoints",
          entity_id: id,
          action: "COLLECTION_CHECKPOINT_AUTO_CLEARED",
          performed_by: user.id,
          correlation_id: context.correlationId,
          metadata: { business_date: today, transferring: owed.length },
        })
        .catch(() => {});
    }
  }

  const required = ["due", "partial", "rejected", "waiting", "revoked"].includes(state);
  const blocking = policy.mode === "enforce" && required;

  const previousDay = previousRows.map((b) => ({
    id: b.id,
    invoiceNumber: b.invoice_number,
    customerName: b.customer_name,
    status: b.status,
    createdAt: b.created_at,
    ownerName: b.owner_name,
    ownerId: b.owner_id,
    enteredBy: b.entered_by,
    total: r2(b.total),
    paid: r2(b.amount_paid),
    pending: r2(b.pending_amount),
    outstanding: r2(b.balance_due),
  }));
  const sum = (k) => r2(previousDay.reduce((s, b) => s + b[k], 0));

  return {
    ...base,
    state,
    required,
    blocking,
    checkpoint: checkpointDto(checkpoint),
    previousDay: {
      date: clock.previous_date,
      bills: previousDay,
      totals: {
        count: previousDay.length,
        paidCount: previousDay.filter((b) => b.outstanding <= 0).length,
        openCount: previousDay.filter((b) => b.outstanding > 0).length,
        total: sum("total"),
        paid: sum("paid"),
        outstanding: sum("outstanding"),
      },
    },
    myBills,
    position: {
      outstanding,
      limit,
      overLimit: outstanding > limit,
      revoked,
      revokedReason: user.credit_limit_revoked_reason || null,
      billsOwed: owed.length,
      billsTransferring: owed.filter((b) => b.pendingTransfer).length,
      // Bills management is collecting (not in myBills, not in outstanding).
      billsWithManagement: managed?.n || 0,
      owedWithManagement: r2(managed?.owed),
    },
  };
};

/** A plan with nothing typed in it yet (a partial save skips it). */
const isBlank = (p) => !p || ((typeof p.reason !== "string" || !p.reason.trim()) && !p.promisedDate);

/**
 * Submit today's plans: one per open bill still owed, except bills with an
 * ownership transfer waiting.
 * With `partial: true` (trial only), bills with nothing typed are left for
 * later and the checkpoint is saved as "partial".
 * @param {{ plans: { billId: string, reason: string, promisedDate?: string }[], partial?: boolean }} body
 */
exports.submit = async (body = {}, context) => {
  const status = await exports.getStatus(context);
  if (status.state === "exempt") throw fail("COLLECTION_NOT_REQUIRED", "Owners are exempt");
  if (status.state === "off") throw fail("COLLECTION_NOT_REQUIRED", "The checkpoint is switched off");
  if (status.state === "done") throw fail("COLLECTION_ALREADY_DONE");
  if (status.state === "quiet") throw fail("COLLECTION_NOT_OPEN", `It opens at ${status.window.start}`);

  const today = status.businessDate;
  const input = new Map(
    (Array.isArray(body.plans) ? body.plans : [])
      .filter((p) => p && UUID_RE.test(p.billId || ""))
      .map((p) => [p.billId, p]),
  );
  const owed = status.myBills.filter((b) => b.outstanding >= OWED_MIN && !b.pendingTransfer);

  const wantsPartial = body.partial === true;
  if (wantsPartial && status.mode !== "record") {
    throw fail(
      "COLLECTION_PARTIAL_NOT_ALLOWED",
      status.trial?.endDate
        ? `The trial ended on ${status.trial.endDate}: every open bill needs a plan, a payment or a transfer`
        : "Every open bill needs a plan, a payment or a transfer",
    );
  }

  const plans = [];
  let skipped = 0;
  for (const b of owed) {
    const p = input.get(b.id);
    const label = `${b.invoiceNumber} (${b.customerName || "no name"})`;
    if (wantsPartial && isBlank(p)) {
      skipped += 1;
      continue;
    }
    if (!p) throw fail("COLLECTION_PLAN_MISSING", `No plan for ${label}`);

    const reason = typeof p.reason === "string" ? p.reason.trim().slice(0, 500) : "";
    if (reason.length < 3) throw fail("COLLECTION_REASON_REQUIRED", `Give a reason for ${label}`);

    const kind = b.dueState === "ok" ? "plan" : b.dueState === "overdue" ? "extension" : "lapsed";
    const promisedDate = p.promisedDate || null;
    if (kind !== "lapsed" || promisedDate) {
      if (!DATE_RE.test(promisedDate || "")) throw fail("COLLECTION_DATE_REQUIRED", `Choose a settlement date for ${label}`);
      if (promisedDate < today || promisedDate > b.latestAllowedDate) {
        throw fail("COLLECTION_DATE_OUT_OF_RANGE", `${label}: between ${today} and ${b.latestAllowedDate}`);
      }
    }
    plans.push({ billId: b.id, kind, reason, promisedDate, dueDate: b.dueDate, outstanding: b.outstanding });
  }

  const pos = status.position;
  const hasExtension = plans.some((p) => p.kind === "extension");
  const hasLapsed = plans.some((p) => p.kind === "lapsed");
  const needsOwner = pos.overLimit || pos.revoked || hasExtension || hasLapsed;

  let cpStatus;
  if (skipped > 0) cpStatus = "partial"; // trial: finished later, never sent to the Owners
  else if (plans.length === 0) cpStatus = "cleared";
  else cpStatus = needsOwner ? "pending" : "auto_approved";

  // Within the limit, ordinary plans stand on their own; over it, an Owner
  // approves everything. Extensions and lapsed bills always wait.
  for (const p of plans) {
    p.status = p.kind === "plan" && !pos.overLimit && !pos.revoked ? "auto_approved" : "pending";
  }

  const id = await repo.saveCheckpoint(
    {
      userId: context.userId,
      businessDate: today,
      status: cpStatus,
      totalOutstanding: pos.outstanding,
      creditLimit: pos.limit,
      overLimit: pos.overLimit,
      hasExtension,
      hasLapsed,
      mode: status.mode,
    },
    plans,
  );
  if (!id) throw fail("COLLECTION_ALREADY_DONE");

  if (cpStatus === "pending") {
    // Don't make the waiter wait for the mail server.
    notifyOwnersPending({ userId: context.userId, today, pos, plans }).catch(() => {});
  }

  await auditRepo
    .log({
      entity: "collection_checkpoints",
      entity_id: id,
      action: cpStatus === "partial" ? "COLLECTION_CHECKPOINT_SAVED_PARTIAL" : "COLLECTION_CHECKPOINT_SUBMITTED",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: {
        business_date: today,
        status: cpStatus,
        bills: plans.length,
        left_for_later: skipped,
        transferring: status.position.billsTransferring,
        outstanding: pos.outstanding,
        limit: pos.limit,
        extensions: plans.filter((p) => p.kind === "extension").length,
        lapsed: plans.filter((p) => p.kind === "lapsed").length,
      },
    })
    .catch(() => {});

  return exports.getStatus(context);
};

exports._internal = { billState, policyOf, trialOf, inQuietHours, addDays, daysBetween };

/* ======================================================
   OWNER APPROVAL (ERP → Approvals)
   ====================================================== */

const isOwnerRole = (context) => context?.role === "owner";
const APPROVAL_FILTERS = {
  pending: ["pending"],
  approved: ["approved"],
  rejected: ["rejected"],
  auto: ["auto_approved", "cleared"],
};

/** Email every Owner that a checkpoint is waiting for them. */
async function notifyOwnersPending({ userId, today, pos, plans }) {
  const user = await repo.getUser(userId);
  const name = user?.name || "A waiter";
  const ext = plans.filter((p) => p.kind === "extension").length;
  const lapsed = plans.filter((p) => p.kind === "lapsed").length;
  const why = [
    pos.overLimit && `over their limit of ${formatKsh(pos.limit)}`,
    ext && `${ext} extension request${ext === 1 ? "" : "s"}`,
    lapsed && `${lapsed} bill${lapsed === 1 ? "" : "s"} past an extension`,
    pos.revoked && "their credit limit is revoked",
  ].filter(Boolean);

  await ownerMail.sendToOwners({
    subject: `Approval needed: ${name}'s collection plan (${formatKsh(pos.outstanding)})`,
    heading: `${name} needs an Owner's approval`,
    lines: [
      `${name} owes ${formatKsh(pos.outstanding)} across ${plans.length} open bill${plans.length === 1 ? "" : "s"} (business day ${today}).`,
      why.length ? `Why it needs you: ${why.join("; ")}.` : "",
      "Approve or reject the plan in ERP. Until then their checkpoint is waiting.",
    ].filter(Boolean),
    actionUrl: ownerMail.erpUrl("/approvals?tab=collections"),
    actionLabel: "Review in ERP",
  });
}

function approvalDto(c) {
  const plans = (c.plans || []).map((p) => ({
    id: p.id,
    billId: p.bill_id,
    invoiceNumber: p.invoice_number,
    customerName: p.customer_name,
    opened: p.opened,
    kind: p.kind,
    reason: p.reason,
    promisedDate: p.promised_date,
    dueDate: p.due_date,
    outstanding: r2(p.outstanding),
    owedNow: r2(p.owed_now),
    billStatus: p.bill_status,
    status: p.status,
    decisionNote: p.decision_note,
  }));
  return {
    id: c.id,
    businessDate: c.business_date,
    status: c.status,
    submittedAt: c.submitted_at,
    decidedAt: c.decided_at,
    decidedBy: c.decided_by,
    decisionNote: c.decision_note,
    user: { ...c.user, credit_limit: r2(c.user?.credit_limit) },
    totalOutstanding: r2(c.total_outstanding),
    owedNow: r2(plans.reduce((t, p) => t + p.owedNow, 0)),
    creditLimit: c.credit_limit == null ? null : r2(c.credit_limit),
    overLimit: c.over_limit,
    hasExtension: c.has_extension,
    hasLapsed: c.has_lapsed,
    plans,
    history: c.history,
  };
}

/** GET /collections/approvals?status=pending|approved|rejected|auto (Owners). */
exports.listApprovals = async (query = {}, context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  const statuses = APPROVAL_FILTERS[query.status || "pending"];
  if (!statuses) throw fail("COLLECTION_INVALID_FILTER");
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 100));
  const rows = await repo.listForApproval({ statuses, limit });
  return rows.map(approvalDto);
};

/**
 * POST /collections/checkpoints/:id/decision (Owners)
 * { decision: "approve" | "reject", note?, plans?: { [planId]: "approve" | "reject" } }
 * Without per-plan choices, the decision applies to every waiting plan.
 * Rejecting anything needs a note; the waiter then submits again.
 */
exports.decide = async (checkpointId, body = {}, context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  if (!UUID_RE.test(checkpointId || "")) throw fail("COLLECTION_CHECKPOINT_NOT_FOUND");
  if (!["approve", "reject"].includes(body.decision)) throw fail("COLLECTION_INVALID_DECISION");

  const all = body.decision === "approve" ? "approved" : "rejected";
  const overrides = body.plans && typeof body.plans === "object" ? body.plans : {};
  const decisions = new Proxy(
    {},
    {
      get: (_, planId) =>
        overrides[planId] === "reject" ? "rejected" : overrides[planId] === "approve" ? "approved" : all,
    },
  );
  const anyRejected = all === "rejected" || Object.values(overrides).includes("reject");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null;
  if (anyRejected && !note) throw fail("COLLECTION_REASON_REQUIRED", "Say why, so the waiter knows what to change");

  const result = await repo.decide({ checkpointId, ownerId: context.userId, decisions, note });
  if (!result) throw fail("COLLECTION_ALREADY_DECIDED");

  await auditRepo
    .log({
      entity: "collection_checkpoints",
      entity_id: checkpointId,
      action: result.status === "approved" ? "COLLECTION_CHECKPOINT_APPROVED" : "COLLECTION_CHECKPOINT_REJECTED",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: { note, extended: result.extended, rejected_plans: result.rejected },
    })
    .catch(() => {});

  return result;
};

exports.countPending = async (context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  return { pending: await repo.countPending() };
};

/* ======================================================
   LAPSES, LIMITS AND RECOVERIES (stage 5)
   ====================================================== */

/** Email the Owners about new lapses: revoked limits and proposed recoveries. */
async function notifyOwnersOfLapses(changes) {
  for (const c of changes) {
    const bills = c.bills || [];
    const total = bills.reduce((t, b) => t + Number(b.owed || 0), 0);
    await ownerMail.sendToOwners({
      subject: c.revoked_now
        ? `Credit limit revoked: ${c.user_name} (${formatKsh(total)} past its final date)`
        : `Payroll recovery proposed: ${c.user_name} (${formatKsh(total)})`,
      heading: c.revoked_now ? `${c.user_name}'s credit limit has been revoked` : `Payroll recovery for ${c.user_name}`,
      lines: [
        ...bills.map(
          (b) => `${b.invoice_number}${b.customer_name ? ` (${b.customer_name})` : ""}: ${formatKsh(b.owed)} still owed after ${b.deadline}.`,
        ),
        c.revoked_now ? `${c.user_name} can't use the POS until an Owner restores the limit.` : "",
        "Confirm or cancel the payroll recovery in ERP.",
      ].filter(Boolean),
      actionUrl: ownerMail.erpUrl("/approvals?tab=recoveries"),
      actionLabel: "Review in ERP",
    });
  }
}

/** Scheduled check (every 10 minutes): act on lapses, in enforce mode only. */
exports.sweepLapses = async () => {
  if ((await repo.getMode()) !== "enforce") return [];
  const changes = await repo.enforceLapses(null);
  if (changes.length) {
    await auditRepo
      .log({
        entity: "collection_checkpoints",
        entity_id: null,
        action: "COLLECTION_LAPSES_ENFORCED",
        performed_by: null,
        metadata: {
          users: changes.map((c) => ({ user: c.user_name, revoked: c.revoked_now, bills: (c.bills || []).length })),
        },
      })
      .catch(() => {});
    await notifyOwnersOfLapses(changes).catch(() => {});
  }
  return changes;
};

/**
 * Enforce mode: a user whose limit is revoked can't open bills or add rounds,
 * and nobody can open a bill in their name. Throws CREDIT_LIMIT_REVOKED.
 */
exports.assertCanServe = async (userIds) => {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length || (await repo.getMode()) !== "enforce") return;
  for (const id of ids) {
    const u = await repo.getUser(id);
    if (u && u.role !== "owner" && u.credit_limit_revoked_at) {
      throw fail("CREDIT_LIMIT_REVOKED", `${u.name}: contact the system administrators for clearance`);
    }
  }
};

/** POST /collections/users/:id/restore-limit { note, creditLimit? } (Owners) */
exports.restoreLimit = async (userId, body = {}, context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  if (!UUID_RE.test(userId || "")) throw fail("USER_NOT_FOUND");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  if (note.length < 3) throw fail("COLLECTION_REASON_REQUIRED", "Say why the limit is restored");
  let creditLimit;
  if (body.creditLimit !== undefined && body.creditLimit !== null && body.creditLimit !== "") {
    creditLimit = Number(body.creditLimit);
    if (!Number.isFinite(creditLimit) || creditLimit < 0) throw fail("INVALID_CREDIT_LIMIT");
  }
  const before = await repo.getUser(userId);
  if (!before) throw fail("USER_NOT_FOUND");

  const result = await repo.restoreLimit({ userId, creditLimit });
  await auditRepo
    .log({
      entity: "profiles",
      entity_id: userId,
      action: "CREDIT_LIMIT_RESTORED",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: {
        note,
        was_revoked: !!before.credit_limit_revoked_at,
        revoked_reason: before.credit_limit_revoked_reason,
        credit_limit: result.user.credit_limit,
        uncovered_lapsed_bills: result.uncoveredLapsed,
      },
    })
    .catch(() => {});
  return { user: { ...result.user, credit_limit: r2(result.user.credit_limit) }, uncoveredLapsed: result.uncoveredLapsed };
};

const RECOVERY_FILTERS = {
  proposed: ["proposed"],
  confirmed: ["confirmed"],
  deducted: ["deducted"],
  cancelled: ["cancelled"],
};

/** GET /collections/recoveries?status=proposed|confirmed|deducted|cancelled (Owners) */
exports.listRecoveries = async (query = {}, context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  const statuses = RECOVERY_FILTERS[query.status || "proposed"];
  if (!statuses) throw fail("COLLECTION_INVALID_FILTER");
  const limit = Math.min(500, Math.max(1, parseInt(query.limit, 10) || 200));
  const rows = await repo.listRecoveries({ statuses, limit });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    amount: r2(r.amount),
    owedNow: r2(r.owed_now),
    reason: r.reason,
    deadline: r.deadline,
    payrollPeriod: r.payroll_period,
    note: r.note,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    decidedBy: r.decided_by,
    user: r.user,
    bill: {
      id: r.bill_id,
      invoiceNumber: r.invoice_number,
      customerName: r.customer_name,
      status: r.bill_status,
      opened: r.opened,
    },
  }));
};

const RECOVERY_ACTIONS = {
  confirm: { from: ["proposed"], to: "confirmed" },
  deducted: { from: ["confirmed"], to: "deducted" },
  cancel: { from: ["proposed", "confirmed"], to: "cancelled" },
};

/**
 * POST /collections/recoveries/:id/{confirm|deducted|cancel} (Owners)
 * confirm: recover through payroll (the bill no longer revokes the limit);
 * deducted: done, with the payroll period; cancel: not recovered, with a reason.
 */
exports.decideRecovery = async (id, action, body = {}, context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  const rule = RECOVERY_ACTIONS[action];
  if (!rule || !UUID_RE.test(id || "")) throw fail("RECOVERY_NOT_FOUND");
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) || null : null;
  const payrollPeriod = typeof body.payrollPeriod === "string" ? body.payrollPeriod.trim().slice(0, 20) || null : null;
  if (action === "cancel" && !note) throw fail("COLLECTION_REASON_REQUIRED", "Say why it won't be recovered");
  if (action === "deducted" && !payrollPeriod) throw fail("RECOVERY_PERIOD_REQUIRED");

  const row = await repo.decideRecovery({ id, from: rule.from, to: rule.to, ownerId: context.userId, note, payrollPeriod });
  if (!row) throw fail("RECOVERY_ALREADY_DECIDED");

  await auditRepo
    .log({
      entity: "staff_debt_recoveries",
      entity_id: id,
      action: `RECOVERY_${rule.to.toUpperCase()}`,
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: { user_id: row.user_id, bill_id: row.bill_id, amount: row.amount, note, payroll_period: payrollPeriod },
    })
    .catch(() => {});
  return { id: row.id, status: row.status };
};

exports.countRecoveriesToConfirm = async (context) => {
  if (!isOwnerRole(context)) throw fail("FORBIDDEN");
  return { proposed: await repo.countRecoveriesToConfirm() };
};
