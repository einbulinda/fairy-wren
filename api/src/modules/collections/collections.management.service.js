/**
 * Management collection checkpoint (ERP → Collections, migration 20261210_002).
 *
 * Management takes over the collection of an open bill: who is responsible
 * for collecting it (a staff member or someone else), the customer's contact,
 * remarks and the date it should be settled by. From then on the bill is out
 * of its owner's POS checkpoint: no plan, not counted against their credit
 * limit, and it never lapses against them. "Return to staff" hands it back.
 *
 * Who: Owners and admins, or a role with the manage_collections permission.
 * Anyone but an Owner is refused on bills they own themselves, so nobody
 * takes their own debts out of their own checkpoint.
 */
const repo = require("./collections.management.repository");
const collectionsRepo = require("./collections.repository");
const collections = require("./collections.service");
const auditRepo = require("../audit/audit.repository");
const stk = require("../mpesa/stk.service");

const { billState, policyOf, addDays, daysBetween } = collections._internal;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DUE_DAYS = 365;
const MAX_GROUP_BILLS = 50;
const OPEN = ["open", "awaiting_confirmation"];

const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const fail = (code, detail) => {
  const err = new Error(code);
  if (detail) err.details = [detail];
  return err;
};
const text = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Owners and admins, or the manage_collections permission. */
const canManage = (context) =>
  ["owner", "admin"].includes(context?.role) || (context?.permissions || []).includes("manage_collections");

/** 2547XXXXXXXX → 07XX XXX XXX (other formats as typed). */
const localPhone = (p) => {
  const s = String(p || "").replace(/^254/, "0");
  return /^0\d{9}$/.test(s) ? `${s.slice(0, 4)} ${s.slice(4, 7)} ${s.slice(7)}` : String(p || "");
};

function assignmentDto(a, today) {
  if (!a) return null;
  const daysLeft = daysBetween(today, a.due_date);
  return {
    id: a.id,
    responsible: { profileId: a.responsible_profile_id, name: a.responsible_name },
    customerContact: a.customer_contact,
    remarks: a.remarks,
    dueDate: a.due_date,
    daysLeft,
    overdue: daysLeft < 0,
    createdBy: a.created_by,
    createdAt: a.created_at,
    updatedBy: a.updated_by,
    updatedAt: a.updated_at,
  };
}

function billDto(b, today, policy) {
  // The staff deadline only applies to staff bills (Owners have no checkpoint).
  const staff = b.owner_role && b.owner_role !== "owner" ? billState(b, today, policy) : null;
  return {
    id: b.id,
    invoiceNumber: b.invoice_number,
    customerName: b.customer_name,
    customerId: b.customer_id,
    status: b.status,
    createdAt: b.created_at,
    businessDate: b.business_date,
    ageDays: daysBetween(b.business_date, today),
    total: r2(b.total),
    paid: r2(b.amount_paid),
    pending: r2(b.pending_amount),
    outstanding: r2(b.payable_amount),
    owner: b.owner_id
      ? { id: b.owner_id, name: b.owner_name, role: b.owner_role, active: b.owner_active !== false }
      : null,
    staffDue: staff ? { dueDate: staff.due, state: staff.state } : null,
    customer: customerOf(b),
    lastPlan: b.last_plan,
    assignment: assignmentDto(b.assignment, today),
  };
}

/**
 * Who the bill is for, to group a customer's bills: their profile (linked, or
 * the one a typed name or alias belongs to), else the typed name.
 */
function customerOf(b) {
  const name = String(b.customer_name || "").trim();
  if (b.profile_id) return { key: `p:${b.profile_id}`, profileId: b.profile_id, name: b.profile_name || name };
  if (name) return { key: `n:${name.toLowerCase()}`, profileId: null, name };
  return { key: `b:${b.id}`, profileId: null, name: "" };
}

async function clockAndPolicy() {
  const clock = await collectionsRepo.getClock();
  const today = clock.business_date;
  return { today, policy: policyOf(clock.settings || {}, today) };
}

/**
 * GET /collections/management
 * → { today, staff, totals, bills } — every bill still owed; the page splits
 *   them into "needs details", "with management" and "past due".
 */
exports.list = async (context) => {
  if (!canManage(context)) throw fail("FORBIDDEN");
  const [{ today, policy }, rows, staff] = await Promise.all([
    clockAndPolicy(),
    repo.listOwedBills(),
    repo.listStaff(),
  ]);
  const bills = rows.map((b) => billDto(b, today, policy));
  const sum = (list) => ({ count: list.length, owed: r2(list.reduce((s, b) => s + b.outstanding, 0)) });
  const managed = bills.filter((b) => b.assignment);
  return {
    today,
    maxDueDate: addDays(today, MAX_DUE_DAYS),
    staff: staff.map((s) => ({ id: s.id, name: s.name, role: s.role })),
    totals: {
      needsDetails: sum(bills.filter((b) => !b.assignment)),
      withManagement: sum(managed),
      pastDue: sum(managed.filter((b) => b.assignment.overdue)),
    },
    bills,
  };
};

/**
 * GET /collections/management/bills/:id/contact → { contact, source } | { contact: null }
 * The number the customer last paid an M-Pesa prompt from, or their profile phone.
 */
exports.suggestContact = async (billId, context) => {
  if (!canManage(context)) throw fail("FORBIDDEN");
  if (!UUID_RE.test(billId || "")) throw fail("BILL_NOT_FOUND");
  const saved = await stk._internal.findSavedPhone({ billId });
  return saved ? { contact: localPhone(saved.phone), source: saved.source } : { contact: null };
};

/** Refuse a bill that is not the user's to take over, or no longer owed. */
function checkOwned(bill, context) {
  if (bill.owner_id === context.userId && context.role !== "owner") {
    throw fail("COLLECTION_OWN_BILL", `${bill.invoice_number} is your own bill`);
  }
}
function checkOwed(bill) {
  if (!OPEN.includes(bill.status) || Number(bill.payable_amount) < 1) {
    throw fail("COLLECTION_BILL_NOT_OWED", `${bill.invoice_number} is ${bill.status === "completed" ? "paid" : bill.status}`);
  }
}

/** The bill, checked: exists and is not the user's own (unless Owner). */
async function ownBillChecked(billId, context) {
  if (!UUID_RE.test(billId || "")) throw fail("BILL_NOT_FOUND");
  const bill = await repo.getBill(billId);
  if (!bill) throw fail("BILL_NOT_FOUND");
  checkOwned(bill, context);
  return bill;
}

/** The details management gives, checked. */
async function checkDetails(body, today) {
  let responsibleProfileId = null;
  let responsibleName = text(body.responsibleName, 120);
  if (body.responsibleProfileId) {
    if (!UUID_RE.test(body.responsibleProfileId)) throw fail("COLLECTION_RESPONSIBLE_REQUIRED");
    const profile = await repo.getProfile(body.responsibleProfileId);
    if (!profile || profile.active === false) {
      throw fail("COLLECTION_RESPONSIBLE_REQUIRED", "That staff member is not active");
    }
    responsibleProfileId = profile.id;
    responsibleName = profile.name;
  }
  if (responsibleName.length < 2) throw fail("COLLECTION_RESPONSIBLE_REQUIRED");

  const customerContact = text(body.customerContact, 100) || null;
  const remarks = text(body.remarks, 1000);
  if (remarks.length < 3) throw fail("COLLECTION_REMARKS_REQUIRED");

  const dueDate = body.dueDate;
  if (!DATE_RE.test(dueDate || "")) throw fail("COLLECTION_DATE_REQUIRED", "Choose the date it should be settled by");
  const maxDue = addDays(today, MAX_DUE_DAYS);
  if (dueDate < today || dueDate > maxDue) {
    throw fail("COLLECTION_DATE_OUT_OF_RANGE", `Between ${today} and ${maxDue}`);
  }
  return { responsibleProfileId, responsibleName, customerContact, remarks, dueDate };
}

/** A Safaricom contact for customers with a profile but no phone: keep it. */
async function keepContact(details, bills) {
  const phone = stk._internal.normalizeStkPhone(details.customerContact);
  if (!phone) return new Set();
  const saved = new Set();
  for (const id of new Set(bills.map((b) => b.customer_id).filter(Boolean))) {
    if (await repo.fillCustomerPhone(id, localPhone(phone).replace(/\s/g, "")).catch(() => false)) saved.add(id);
  }
  return saved;
}

const auditSaved = (row, bill, details, context, extra = {}) =>
  auditRepo
    .log({
      entity: "bill_collection_assignments",
      entity_id: row.id,
      action: row.created ? "COLLECTION_ASSIGNED" : "COLLECTION_ASSIGNMENT_UPDATED",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: {
        bill_id: bill.id,
        invoice_number: bill.invoice_number,
        owner_id: bill.owner_id,
        outstanding: r2(bill.payable_amount),
        responsible_profile_id: details.responsibleProfileId,
        responsible_name: details.responsibleName,
        due_date: details.dueDate,
        ...extra,
      },
    })
    .catch(() => {});

/**
 * PUT /collections/management/bills/:id
 * { responsibleProfileId? | responsibleName?, customerContact?, remarks, dueDate }
 * Records (or updates) management's collection details for the bill.
 */
exports.assign = async (billId, body = {}, context) => {
  if (!canManage(context)) throw fail("FORBIDDEN");
  const bill = await ownBillChecked(billId, context);
  checkOwed(bill);
  const { today, policy } = await clockAndPolicy();
  const details = await checkDetails(body, today);

  const saved = await repo.saveAssignment({ billId: bill.id, ...details, by: context.userId });
  const kept = await keepContact(details, [bill]);
  await auditSaved(saved, bill, details, context, { contact_saved_to_customer: kept.size > 0 });

  return billDto(await repo.getBill(bill.id), today, policy);
};

/**
 * PUT /collections/management/bills
 * { billIds: [...], ...details } — one set of details for several bills of a
 * customer (all saved, or none). Returns the bills.
 */
exports.assignMany = async (body = {}, context) => {
  if (!canManage(context)) throw fail("FORBIDDEN");
  const ids = [...new Set((Array.isArray(body.billIds) ? body.billIds : []).filter((id) => UUID_RE.test(id || "")))];
  if (!ids.length) throw fail("BILL_NOT_FOUND");
  if (ids.length > MAX_GROUP_BILLS) throw fail("COLLECTION_TOO_MANY_BILLS", `At most ${MAX_GROUP_BILLS} bills at once`);

  const bills = await repo.getBills(ids);
  if (bills.length !== ids.length) throw fail("BILL_NOT_FOUND", "One of the bills no longer exists");
  for (const b of bills) {
    checkOwned(b, context);
    checkOwed(b);
  }
  const { today, policy } = await clockAndPolicy();
  const details = await checkDetails(body, today);

  const rows = await repo.saveAssignments(bills.map((b) => ({ billId: b.id, ...details, by: context.userId })));
  const kept = await keepContact(details, bills);
  const byBill = new Map(bills.map((b) => [b.id, b]));
  for (const row of rows) {
    const bill = byBill.get(row.bill_id);
    await auditSaved(row, bill, details, context, {
      group_size: bills.length,
      contact_saved_to_customer: kept.has(bill.customer_id),
    });
  }

  return (await repo.getBills(ids)).map((b) => billDto(b, today, policy));
};

/**
 * POST /collections/management/bills/:id/release { note? }
 * Hands the bill back to its owner's POS checkpoint.
 */
exports.release = async (billId, body = {}, context) => {
  if (!canManage(context)) throw fail("FORBIDDEN");
  const bill = await ownBillChecked(billId, context);
  const id = await repo.releaseAssignment({ billId: bill.id, by: context.userId, note: text(body.note, 500) || null });
  if (!id) throw fail("COLLECTION_ASSIGNMENT_NOT_FOUND");

  await auditRepo
    .log({
      entity: "bill_collection_assignments",
      entity_id: id,
      action: "COLLECTION_ASSIGNMENT_RELEASED",
      performed_by: context.userId,
      correlation_id: context.correlationId,
      metadata: { bill_id: bill.id, invoice_number: bill.invoice_number, owner_id: bill.owner_id },
    })
    .catch(() => {});

  const { today, policy } = await clockAndPolicy();
  return billDto(await repo.getBill(bill.id), today, policy);
};

exports._internal = { canManage, localPhone, customerOf };
