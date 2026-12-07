jest.mock("../../../config/db", () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock("../collections.repository");
jest.mock("../../bills/bills.repository", () => ({ getProfileNames: jest.fn() }));
jest.mock("../../audit/audit.repository", () => ({ log: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../../../utils/ownerMail", () => ({ sendToOwners: jest.fn().mockResolvedValue({ sent: true }), erpUrl: (p) => p }));

const repo = require("../collections.repository");
const billsRepo = require("../../bills/bills.repository");
const auditRepo = require("../../audit/audit.repository");
const ownerMail = require("../../../utils/ownerMail");
const debts = require("../collections.debts.service");
const { promiseOutcome } = debts._internal;

const OWNER = { userId: "99999999-9999-4999-8999-999999999999", role: "owner", correlationId: "c" };
const WAITER = { userId: "11111111-1111-4111-8111-111111111111", role: "waitress" };
const BILL = "22222222-2222-4222-8222-222222222222";
const SETTINGS = { collection_cutoff_date: "2026-12-01", collection_max_days: "5", collection_extension_max_days: "5" };

const owed = (over = {}) => ({
  id: BILL, invoice_number: "FW0001", customer_name: "Steve", status: "open",
  business_date: "2026-12-01", base_due: "2026-12-06", extended_until: null,
  total: "1000", amount_paid: "0", pending_amount: "0", balance_due: "1000", payable_amount: "1000",
  owner_id: "u1", owner_name: "Amy", owner_role: "waitress", owner_active: true,
  credit_limit: "5000", owner_revoked: false, recovery_status: null, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  repo.getClock.mockResolvedValue({ business_date: "2026-12-20", settings: SETTINGS });
});

describe("owner only", () => {
  it.each([
    ["getDebts", () => debts.getDebts(WAITER)],
    ["writeOff", () => debts.writeOff(BILL, { reason: "gone" }, WAITER)],
    ["listWriteOffs", () => debts.listWriteOffs({}, WAITER)],
    ["getPromiseReport", () => debts.getPromiseReport({}, WAITER)],
    ["getCheckpointLog", () => debts.getCheckpointLog({}, WAITER)],
  ])("%s refuses other roles", async (_, call) => {
    await expect(call()).rejects.toThrow("FORBIDDEN");
  });
});

describe("checkpoint log", () => {
  it("shows the current month by default", async () => {
    repo.listCheckpointLog.mockResolvedValue([]);
    const r = await debts.getCheckpointLog({}, OWNER);
    expect(r).toMatchObject({ from: "2026-12-01", to: "2026-12-20" });
    expect(repo.listCheckpointLog).toHaveBeenCalledWith(expect.objectContaining({ from: "2026-12-01", to: "2026-12-20" }));
  });

  it("keeps a range that was asked for", async () => {
    repo.listCheckpointLog.mockResolvedValue([]);
    const r = await debts.getCheckpointLog({ from: "2026-11-10", to: "2026-11-15" }, OWNER);
    expect(r).toMatchObject({ from: "2026-11-10", to: "2026-11-15" });
  });
});

describe("debts by staff member", () => {
  it("groups by owner, departed staff first, with due state and age buckets", async () => {
    repo.listOwedBills.mockResolvedValue([
      owed({ id: "b1", balance_due: "3000", business_date: "2026-12-18", base_due: "2026-12-23" }), // ok, 2 days
      owed({ id: "b2", balance_due: "500", business_date: "2026-12-12", base_due: "2026-12-17" }), // overdue, 8 days
      owed({ id: "b3", balance_due: "200", owner_id: "u2", owner_name: "Bo", owner_active: false,
             business_date: "2026-08-01", base_due: "2026-12-06" }), // lapsed, left
    ]);
    const r = await debts.getDebts(OWNER);
    expect(r.totals).toMatchObject({ owed: 3700, bills: 3, state: { ok: 3000, overdue: 500, lapsed: 200 } });
    expect(r.totals.age).toMatchObject({ d0_5: 3000, d6_10: 500, d90plus: 200 });
    expect(r.departed).toEqual({ owed: 200, bills: 1, staff: 1 });
    expect(r.staff.map((g) => g.user.name)).toEqual(["Bo", "Amy"]);
    expect(r.staff[1].owed).toBe(3500);
    expect(r.staff[1].bills[0].id).toBe("b2"); // oldest first
  });
});

describe("write-off", () => {
  const result = {
    id: "w1", bill_id: BILL, invoice_number: "FW0001", customer_name: "Steve", owner_id: "u2",
    amount: 2480, journal_entry_id: "j1", recoveries_cancelled: 1,
  };

  it("needs a reason", async () => {
    await expect(debts.writeOff(BILL, { reason: " x " }, OWNER)).rejects.toThrow("BAD_DEBT_REASON_REQUIRED");
    expect(repo.writeOffBill).not.toHaveBeenCalled();
  });

  it("rejects a bad bill id", async () => {
    await expect(debts.writeOff("nope", { reason: "gone" }, OWNER)).rejects.toThrow("BILL_NOT_FOUND");
  });

  it("names missing GL accounts instead of failing as unexpected", async () => {
    repo.writeOffBill.mockRejectedValue(new Error("Missing GL account 7209 or 1201"));
    await expect(debts.writeOff(BILL, { reason: "gone" }, OWNER)).rejects.toThrow("BAD_DEBT_ACCOUNTS_MISSING");
  });

  it("writes off, audits and emails the Owners", async () => {
    repo.writeOffBill.mockResolvedValue(result);
    billsRepo.getProfileNames.mockResolvedValue({ u2: "Sheila", [OWNER.userId]: "Grace" });
    const r = await debts.writeOff(BILL, { reason: "  Staff left, customer unreachable " }, OWNER);
    expect(repo.writeOffBill).toHaveBeenCalledWith({ billId: BILL, by: OWNER.userId, reason: "Staff left, customer unreachable" });
    expect(r).toMatchObject({ amount: 2480, journalEntryId: "j1", recoveriesCancelled: 1 });
    expect(auditRepo.log).toHaveBeenCalledWith(expect.objectContaining({ action: "BILL_WRITTEN_OFF", entity_id: BILL }));
    const mail = ownerMail.sendToOwners.mock.calls[0][0];
    expect(mail.subject).toBe("Bad debt written off: FW0001 (KSh 2,480)");
    expect(mail.lines.join(" ")).toMatch(/owned by Sheila.*Written off by Grace/);
  });

  it.each(["BAD_DEBT_NOT_OPEN", "BAD_DEBT_PENDING_PAYMENTS", "BAD_DEBT_NOTHING_OWED", "BAD_DEBT_RECOVERED"])(
    "passes on %s from the database",
    async (code) => {
      repo.writeOffBill.mockRejectedValue(Object.assign(new Error(code), { detail: "bill FW0001" }));
      await expect(debts.writeOff(BILL, { reason: "gone" }, OWNER)).rejects.toMatchObject({ message: code, details: ["bill FW0001"] });
      expect(ownerMail.sendToOwners).not.toHaveBeenCalled();
    },
  );
});

describe("promises kept vs missed", () => {
  const p = (over) => ({ promised_date: "2026-12-10", bill_status: "open", balance_due: "1000", last_paid_on: null, ...over });
  it.each([
    ["paid on the promised day", { bill_status: "completed", balance_due: "0", last_paid_on: "2026-12-10" }, "kept"],
    ["paid before", { bill_status: "completed", balance_due: "0", last_paid_on: "2026-12-08" }, "kept"],
    ["paid late", { bill_status: "completed", balance_due: "0", last_paid_on: "2026-12-11" }, "missed"],
    ["still owed after the date", {}, "missed"],
    ["written off", { bill_status: "written_off" }, "missed"],
    ["date not reached yet", { promised_date: "2026-12-25" }, "due"],
    ["due today, not yet paid", { promised_date: "2026-12-20" }, "due"],
  ])("%s → %s", (_, over, outcome) => {
    expect(promiseOutcome(p(over), "2026-12-20")).toBe(outcome);
  });

  it("totals per staff member with a kept rate", async () => {
    const row = (owner, over) => ({
      bill_id: BILL, owner_id: owner, owner_name: owner === "u1" ? "Amy" : "Bo", owner_role: "waitress",
      owner_active: true, kind: "plan", promised_on: "2026-12-05", outstanding: "100",
      invoice_number: "FW0001", customer_name: "Steve", ...p(over),
    });
    repo.listPromises.mockResolvedValue([
      row("u1", { bill_status: "completed", balance_due: "0", last_paid_on: "2026-12-09" }),
      row("u1", {}),
      row("u1", { bill_status: "completed", balance_due: "0", last_paid_on: "2026-12-10" }),
      row("u2", { promised_date: "2026-12-30" }),
    ]);
    const r = await debts.getPromiseReport({ from: "2026-12-01", to: "2026-12-31" }, OWNER);
    expect(repo.listPromises).toHaveBeenCalledWith({ from: "2026-12-01", to: "2026-12-31" });
    expect(r.totals).toMatchObject({ kept: 2, missed: 1, due: 1, keptAmount: 200, keptRate: 67 });
    const amy = r.staff.find((s) => s.user.name === "Amy");
    expect(amy).toMatchObject({ kept: 2, missed: 1, keptRate: 67 });
    expect(r.staff.find((s) => s.user.name === "Bo").keptRate).toBeNull();
  });

  it("defaults to the last 30 days and checks the range", async () => {
    repo.listPromises.mockResolvedValue([]);
    const r = await debts.getPromiseReport({}, OWNER);
    expect([r.from, r.to]).toEqual(["2026-11-21", "2026-12-20"]);
    await expect(debts.getPromiseReport({ from: "2026-12-10", to: "2026-12-01" }, OWNER)).rejects.toThrow(
      "COLLECTION_INVALID_RANGE",
    );
    await expect(debts.getPromiseReport({ from: "2024-01-01", to: "2026-12-01" }, OWNER)).rejects.toThrow(
      "COLLECTION_INVALID_RANGE",
    );
  });
});
